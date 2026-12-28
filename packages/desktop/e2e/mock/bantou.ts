import type { CenterSettings, Session, SessionList } from "../../../ui/types";

/** One session's SessionChanges answer. statuses: the change's status as the center returns it (any string; unknown ones are dropped by the client). */
export type SessionChangesReply = { rows?: { name: string; id: string; title?: string; status?: string }[]; names?: string[]; ids?: Record<string, string>; titles?: Record<string, string>; statuses?: Record<string, string>; error?: string; held?: boolean };

/** One request of the changes list as the center's `sessionRequest` answers it (what OpenSpec MCP holds). */
export type RequestSeed = {
  title?: string | null;
  lane?: string | null;
  project?: string | null;
  kind?: string | null;
  protocol?: string | null;
  tags?: string[] | null;
  change?: string | null;
  updatedAt?: number | string | null;
  body?: string | null;
  artifacts?: { name: string; capability?: string | null; status: string; present: boolean; approval?: { approved: boolean; approvedAt?: string | null } }[] | null;
  missingSources?: { item: string; artifact?: string | null; service?: string | null; kind: string; reason: string; detail?: string | null }[];
  deletable?: boolean;
  /** `sessionRequestArtifact` content by `name` or `name:capability`; `{ error }` fails, "" is an empty answer. */
  contents?: Record<string, string | { error: string }>;
  /** `sessionRequest` fails with this (a GraphQL error with `code`, e.g. NOT_FOUND / EXTERNAL_UNAVAILABLE). */
  readError?: { message: string; code: string };
  /** `deleteSessionRequest` is refused with this (no `error`: it succeeds). `held`: it waits for releaseDelete. */
  deleteError?: { message: string; code: string; reason?: string; missing?: string[] };
  deleteHeld?: boolean;
  /** `deleteSessionRequest` is sent and no answer comes back: the call fails with no code (the connection broke). */
  deleteNoAnswer?: boolean;
};

export interface Seed {
  /** Requests of the changes list by id (a row's `requirementId`; a row without an entry here gets a plain request). */
  requests?: Record<string, RequestSeed>;
  /** A center older than `SessionChange.requirementId`: a query asking for it fails GraphQL validation as a whole. */
  centerWithoutRequirementId?: boolean;
  /** A center older than the request detail: `sessionRequest` / `sessionRequestArtifact` / `deleteSessionRequest` are unknown to it. */
  centerWithoutRequestDetail?: boolean;
  /** Names of the sessions the center lists (connected). */
  sessions?: string[];
  /** An older center: its SessionChange has no `title`, so a query asking for it fails GraphQL validation as a whole. */
  centerWithoutChangeTitle?: boolean;
  /** Per-session SessionChanges responses. Held responses wait for releaseSessionChanges. */
  sessionChanges?: Record<string, SessionChangesReply>;
  /** A center older than `SessionChange.status` (it has `title`): a query asking for status fails GraphQL validation as a whole. */
  centerWithoutChangeStatus?: boolean;
  /** UI8: the center has no `protocolFeatures` (a version before C3). */
  protocolFeaturesUnsupported?: boolean;
  /** Merged into the mocked center settings. */
  center?: Partial<CenterSettings>;
  /** When set, `plugin:updater|check` reports this release as available. */
  update?: { version: string; currentVersion?: string; body?: string };
  /** The first this-many `plugin:updater|check` calls fail (offline at launch). */
  updateCheckFailures?: number;
  /** `launch_lan_blocked` result: the app runs under a responsible process that is gone (restart after an update). */
  lanBlockedByRelaunch?: boolean;
  /** Tauri window label reported to the app (default "main"; other labels skip the auto update check). */
  windowLabel?: string;
}

export interface InvokeRecord {
  cmd: string;
  args: Record<string, unknown>;
}

type Emit = (event: string, payload: unknown) => void;

/** A GraphQL error with `extensions.code`, as the center's resolvers throw it. */
class MockGqlError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly extra: { reason?: string; missing?: string[]; agentCode?: string; repoCode?: string } = {},
  ) {
    super(message);
  }
}

/**
 * In-browser stand-in for the Rust backend, so the UI flow can be driven without a process.
 */
export class MockBantou {
  update: Seed["update"];
  /** Remaining `plugin:updater|check` calls that fail; each failure counts down. */
  updateCheckFailures = 0;
  windowLabel = "main";
  /** bind "" = no IP saved: center_get_settings shows the default (first external IPv4). */
  center: CenterSettings = { enabled: false, port: 7910, bind: "", workspace: "~/.bantou", token: "mock-token-000000000000000000000001" };
  /** Number of tokens minted by center_regenerate_token (the next one is mock-token-<n>). */
  private tokenSeq = 1;
  /** This machine's addresses now (center_local_ips / center_ip_status); a spec can drop one to make a saved IP vanish. */
  localIps: string[] = [...MOCK_IPS];
  /** When set, center_status reports `attached` (a center of bantou-center holds this PC's port); a string is the reason it does not answer. */
  centerAttached: boolean | string = false;
  /** When set, center_status reports `stopped` even while this PC's center is on (turned on, not started yet). */
  centerNotStarted = false;
  /** When set, center_status reports that the center could not listen. */
  centerBindFailed = false;
  /** Whether the mocked center answers (center_connection). */
  centerReachable = true;
  /** When set, the center cannot be asked and this is the error (e.g. macOS denying LAN access). */
  centerUnreachableError: string | null = null;
  /** The center answers, but could not read some of its session records: the `reason` of `sessions` (with `reachable` true). */
  sessionsReason: string | null = null;
  /** Ids of the GraphQL requests (`center_graphql_fetch`) not answered yet; `center_graphql_cancel` removes one. */
  graphqlLive = new Set<number>();
  centerWithoutChangeTitle = false;
  centerWithoutChangeStatus = false;
  /** The center's update state (`centerUpdate`). */
  centerUpdate: Record<string, unknown> = {
    currentVersion: "0.1.78", appVersion: "0.1.78", latestVersion: null, checkedAt: null, state: "idle", step: null, message: null,
    canUpdate: true, canUpdateReason: null, host: "mock-host", workingSessions: [], available: false, resultAt: null,
  };
  /** An older center: the update documents fail validation. */
  centerUpdateUnsupported = false;
  /** What `checkCenterUpdate` turns the state into (merged). */
  centerUpdateCheckResult: Record<string, unknown> = {};
  /** `startCenterUpdate` is refused with this message. */
  centerUpdateStartRefusal: string | null = null;
  /** What the state becomes when an update is accepted (merged). */
  centerUpdateStartResult: Record<string, unknown> = { state: "updating", step: "downloading" };
  /** The update operations asked, in order (`CenterUpdate`, `CheckCenterUpdate`, `StartCenterUpdate:<version>`). */
  centerUpdateCalls: string[] = [];
  /** How long `centerUpdate` (the read) takes to answer. */
  centerUpdateReadDelayMs = 0;
  /** Each server's max parallel (`serverMaxParallel.servers`). */
  serverMaxParallel: Record<string, unknown>[] = [];
  /** `serverMaxParallel.brokerError` (the center could not ask the broker). */
  serverMaxParallelBrokerError: string | null = null;
  /** How long `serverMaxParallel` (the read) takes to answer. */
  serverMaxParallelReadDelayMs = 0;
  /** `serverMaxParallel` (the read) fails with this GraphQL error (not a schema rejection). */
  serverMaxParallelReadError: string | null = null;
  /** How many times `serverMaxParallel` was read. */
  serverMaxParallelReads = 0;
  /** Per server: how long `setServerMaxParallel` takes (over `serverMaxParallelSetDelayMs`). */
  serverMaxParallelSetDelayByServer: Record<string, number> = {};
  /** On a refusal (`serverMaxParallelRefusal`), the server's state now it answers (else the row's value as is). */
  serverMaxParallelRefusalState: { setting: number | null; default: number; effective: number } | null = null;
  /** `setServerMaxParallel` answers `ok: true` without `maxParallel`. */
  serverMaxParallelOkWithoutValue = false;
  /** An older center: no `serverMaxParallel` / `setServerMaxParallel`. */
  serverMaxParallelUnsupported = false;
  /** `setServerMaxParallel` fails with this GraphQL error (the center refused: timeout, broker away…). */
  serverMaxParallelSetError: string | null = null;
  /** `setServerMaxParallel` answers `ok: false` with this text (the server refused). */
  serverMaxParallelRefusal: string | null = null;
  /** How long `setServerMaxParallel` takes to answer. */
  serverMaxParallelSetDelayMs = 0;
  /** The `setServerMaxParallel` arguments, in order. */
  serverMaxParallelSetArgs: { server: string; maxParallel: number | null }[] = [];
  /** The `startCenterUpdate` arguments, in order. */
  centerUpdateStartArgs: { version: string; host: string; acknowledgedSessions: string[] }[] = [];
  sessionChangesRequests: string[] = [];
  sessionChangesResponses: string[] = [];
  centerWithoutRequirementId = false;
  centerWithoutRequestDetail = false;
  /** `sessionRequest` reads (request id), `sessionRequestArtifact` reads (`id/name[:capability]`) and `deleteSessionRequest` sends (request id), in order. */
  requestReads: string[] = [];
  artifactReads: string[] = [];
  deleteCalls: string[] = [];
  private readonly requests: Record<string, RequestSeed>;
  private heldDelete: (() => void) | null = null;
  private readonly sessionChanges: NonNullable<Seed["sessionChanges"]>;
  private readonly heldSessionChanges = new Map<string, () => void>();
  /** Open GraphQL subscriptions (SSE streams) by request id: what `centerSessionsChanged` / `sessionOutput` … feed. */
  private graphqlSubs = new Map<number, { op: string; session?: string; send: (event: string, data: unknown) => void; end: () => void }>();
  centerRc = [
    { project: "alpha", path: "/ws/alpha", state: "connected", pid: 4301, sessionUrl: "https://claude.ai/code/session_mock", restarts: 0 },
    { project: "beta", path: "/ws/beta", state: "stopped", pid: null, sessionUrl: null, restarts: 2 },
  ];
  /** `server_list` result (center `ServerListEntry[]`): the peers registered on the broker with protocol "bantou". */
  centerServers: Record<string, unknown>[] = [{ name: "srv1", host: "mac200", protocol: "2.0.0", last_seen: "2026-10-31T00:00:00.000Z" }];
  /** When set, `server_list` fails with this message. */
  centerServersError: string | null = null;
  /** #43: `remoteAgentServers` (null = an older center without it). `remoteSelections`: saved selections per session. */
  remoteAgentServers: { name: string; connected: boolean; state: string; version: string | null; message?: string | null; agents: { pluginId: string; defaultModelId: string | null; models: { modelId: string; label: string }[] }[] | null }[] | null = [
    { name: "srv1", connected: true, state: "known", version: "2.5.0", agents: [{ pluginId: "claude", defaultModelId: "sonnet", models: [{ modelId: "sonnet", label: "Sonnet" }, { modelId: "opus", label: "Opus" }] }, { pluginId: "codex", defaultModelId: null, models: [{ modelId: "gpt-5", label: "GPT-5" }] }] },
    { name: "srv2", connected: true, state: "known", version: "2.5.0", agents: [{ pluginId: "claude", defaultModelId: "haiku", models: [{ modelId: "haiku", label: "Haiku" }] }] },
    { name: "old1", connected: true, state: "unsupported", version: "2.3.0", agents: null },
  ];
  remoteSelections: Record<string, { server: string; pluginId: string; modelId: string; state: string; message: string | null }[]> = {};
  /** When set, `remoteAgentServers` fails with this message. */
  remoteServersError: string | null = null;
  /** When set, `setRemoteAgent` fails with this message. */
  remoteSetError: string | null = null;
  /** When true, `setRemoteAgent` fails like a cut connection. */
  remoteSetNetworkDown = false;
  /** How many times `remoteAgentServers` was read. */
  remoteServersReads = 0;
  /** What each `setRemoteAgent` carried. */
  setRemoteRequests: Record<string, unknown>[] = [];
  /** `remote_list` result (center `RemoteView[]`): one remote-cap per server (`remote_id` = cap_id, `owners`, `pending`, latest `result`; no history). */
  centerRemotes: unknown[] = [];
  /** While true, `remotes` reads wait (pending ones are counted in `centerRemotesPending`) until it turns false. */
  centerRemotesHold = false;
  centerRemotesPending = 0;
  /** `session_list` result (center `SessionInfo[]`); `session_create` appends to it. */
  centerSessions: Record<string, unknown>[] = [];
  /** The list as last fetched (memory on the Rust side, `SessionCache`). */
  sessionCache: SessionList = { sessions: [], reachable: true, reason: null, rev: 0 };
  /** When set, `session_create` fails with this message (center error). */
  centerSessionCreateError: string | null = null;
  /** `session_create` answers this many ms after it listed the session (the real center lists it, then starts and settles it). 0: at once. */
  centerSessionCreateDelayMs = 0;
  /** `session_update` answers this many ms after it renamed in the center's list (the real center lists, then settles). 0: at once. */
  centerSessionUpdateDelayMs = 0;
  /** When set, `session_update` fails with this message (center error). */
  centerSessionUpdateError: string | null = null;
  /** The center's `workspace` (`center_info`; `session_path_hints`). null: not set / an older center. */
  centerWorkspace: string | null = "/mock/ws";
  /** What the folder dialog (`pick_directory`) returns (null: cancelled). */
  pickedDirectory: string | null = null;
  /** When set, the folder dialog (`pick_directory`) fails with this message (no dialog on this OS). */
  pickError: string | null = null;
  /** Project settings the center keeps per session name (`session_settings_get` / `_update`, merged; `null` removes an item). */
  centerSettings: Record<string, Record<string, unknown>> = {};
  /** The center-wide settings (`center_settings_get` / `_update`, merged; `null` removes an item). */
  centerCommonSettings: Record<string, unknown> = {};
  /** When set, `center_settings_get` / `center_settings_update` fail with this message (center not reachable). */
  centerCommonSettingsError: string | null = null;
  /** When set, `session_settings_update` fails with this message (center isError / not reachable). */
  centerSettingsUpdateError: string | null = null;
  /** When set, the server center (IP) refuses to hand out a key: center_connection reports this reason. */
  centerKeyRefused: string | null = null;
  /** When set, center_set_settings fails with this message (a failed save). */
  centerSetSettingsError: string | null = null;
  /** sessionUrl `session_create` returns (null: not connected yet). */
  centerSessionUrl: string | null = "https://claude.ai/code/session_mock";
  /** URL `session_login` reports (what claude's `/login` printed). */
  centerLoginUrl: string | null = "https://claude.com/cai/oauth/authorize?code=true&client_id=mock&state=mock-state";
  /** What `session_login_code` answers (center `LoginCodeResult` without `name`); `ok: false` is an isError result. */
  centerLoginCodeResult: { ok: boolean; auth: string; error: string | null } = { ok: true, auth: "ok", error: null };
  /** `session_login` / `session_login_code` / `rc_stop` / `rc_start` calls, in order. */
  loginCalls: { tool: string; name: string; code?: string; resume?: boolean }[] = [];
  calls: InvokeRecord[] = [];
  /** The center's approval ledger (`approvals`, GraphQL `Approval`s). Fill it with `approvalAsk`. */
  approvals: Record<string, unknown>[] = [];
  /** The kind of the key this desktop calls the center with: an `mcp` key cannot resolve (the center answers FORBIDDEN). */
  approvalKeyKind: "desktop" | "mcp" = "desktop";
  /** The agent plugin catalog (`agentPluginCatalog` and its 4 mutations; writes need a desktop key). */
  /** The per-server sync status (#84; `agentPluginCatalogSync`). */
  agentPluginSync: Record<string, unknown>[] = [
    { server: "srv-a", applied: { catalogId: "c", revision: 1 }, matchesMaster: true, notified: null, plugins: [{ pluginId: "codex", pluginVersion: "1.2.0", state: "ready", reason: null }] },
    { server: "srv-b", applied: { catalogId: "c", revision: 0 }, matchesMaster: false, notified: { catalogId: "c", revision: 1 }, plugins: [{ pluginId: "fresh", pluginVersion: null, state: "preparing", reason: null }, { pluginId: "broken", pluginVersion: null, state: "failed", reason: "sha256 が合わない" }] },
  ];
  agentPlugins: Record<string, unknown>[] = [
    { pluginId: "codex", enabled: true, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: "1.2.0", contractVersion: "1", execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: { retries: 3 } }, state: "ready", lastError: null, models: [{ id: "gpt-5", displayName: "GPT-5", default: true }, { id: "gpt-5-mini", displayName: "GPT-5 mini" }], settingsSchema: { retries: { type: "number", default: 1 } }, lastCheckAt: Date.UTC(2026, 0, 2, 3, 4), updateError: "2.0.0: manifest が読めない" },
    { pluginId: "fresh", enabled: true, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: null, contractVersion: null, execution: null, state: "preparing", lastError: null, models: null, settingsSchema: null, lastCheckAt: null, updateError: null },
    { pluginId: "broken", enabled: false, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: null, contractVersion: null, execution: null, state: "failed", lastError: "no release found", models: null, settingsSchema: null, lastCheckAt: null, updateError: null },
  ];
  /** `resolveApproval` / `rejectApproval` / `revokeApproval` calls, in order. */
  approvalCalls: { op: string; id: string; option?: string }[] = [];
  /** Entry ids for which the next press loses to another desktop (it resolved first): the press answers ALREADY_RESOLVED. */
  private approvalRace = new Map<string, string>();
  /** Keys minted by `center_connect_snippets` with kind "mcp" (`POST /auth/key`). */
  mcpKeysMinted = 0;
  /** The `kind` the center's answer to a request for an `mcp` key carries (`POST /auth/key` → `{ key, kind }`). null: none (a center before it); the host app then refuses the key. */
  mcpKeyAnswerKind: string | null = "mcp";
  /** An older center: its Session has no `inputLocked`, so a document asking for it fails GraphQL validation as a whole. */
  centerWithoutInputLock = false;
  /** An older center (before the agent adapters): no `agents` query, no `Session.agent` / `capabilities`, no `agent` argument. */
  centerWithoutAgents = false;
  /** The center's `agents`. Default: claude only (the center of today). */
  centerAgents: Record<string, unknown>[] = [
    { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
  ];
  /** W41: named agents (`namedAgents`); null (the default, so the older specs keep their screen) = an older center (no such query). */
  namedAgents: Record<string, unknown>[] | null = null;
  /** W65: the agentLogin API (false = an older center without it, so the older specs keep their screen). */
  agentLoginSupported = false;
  /** W65: the one fake login attempt; a spec moves its `state` (and the agent's `login`). */
  agentLogin: Record<string, unknown> | null = null;
  /** W65: the center's refusal of the next start (e.g. the 10 s interval). */
  agentLoginRefuse: string | null = null;
  /** W72: true = every `AgentLoginAttempt` poll fails (the center is unreachable). */
  agentLoginPollFail = false;
  /** W73: `RestartSession` of these sessions fails (OPERATION_FAILED). */
  restartFail: string[] = [];
  /** W41: each named-agent mutation and its variables. */
  namedAgentOps: { op: string; vars: Record<string, unknown> }[] = [];
  /**
   * 0.1.111: the center treats every agent alike (named-agents.md A.5): the new fields of a NamedAgent, `submitAgentCredential` and
   * `namedAgentChanged` are there, and every agent can be logged in. false = an older center: each of them is a validation error.
   */
  agentsV2 = false;
  /** 0.1.112: the center has the agents' colour and the new-session default (`color`, `isNewSessionDefault`, `setDefaultAgent`). false = a 0.1.111 center: each is a validation error. Needs `agentsV2`. */
  agents112 = false;
  /** The center has the default model (`defaultModelId`, `defaultModelUsable`, `agents.models`). false = a 0.1.112 center: each is a validation error. Needs `agents112`. */
  agentsModel = false;
  /** How long the agent mutations take (ms), and a message the next one refuses with (once; `failAgentCode` as its agentCode). */
  agentOpDelayMs = 0;
  /** The center has `agentDeleteEstimate` / `deleteNamedAgentWithHandover` (false = an older center: a validation error). */
  agentDelete = false;
  /** Sessions that are running (their move is deferred), and: the next removal finds the estimate changed (nothing removed). */
  deleteRunning: string[] = [];
  deleteDiffer = false;
  deleteCountDiffer = false;
  failNextAgentOp: string | null = null;
  failAgentCode: string | null = null;
  /** 0.1.111: how long the center takes to answer `namedAgents` (it asks the versions first). */
  namedAgentsDelayMs = 0;
  /** 0.1.111: what `submitAgentCredential` answers (ok false + reason = the center's refusal). The pasted value is never kept (its length is). */
  agentCredentialResult: { ok: boolean; reason: string | null } = { ok: true, reason: null };
  /** 0.1.111: `submitAgentCredential` does not answer while true (the center is checking the value). */
  agentCredentialHold = false;
  /** The state an agent had before its login was started (back to it when the login fails or is cancelled). */
  private agentLoginBefore: Record<string, unknown> = {};
  /** W41: the `agentId` of each createSession (undefined: not sent). */
  createAgentIds: unknown[] = [];
  /** #229: the center's repository connections; null (the default, so the older specs keep their screen) = an older center (no such query, no `repository` argument). */
  repoConnections: Record<string, unknown>[] | null = null;
  /** #229: `repoConnectionRepos` by connection id: the repositories, or the center's refusal. */
  repoRepos: Record<string, Record<string, unknown>[] | { message: string; repoCode: string }> = {};
  /** #229: what each createSession carried as `repository` (undefined: not sent) and as `path`. */
  createRepositories: { repository: unknown; path: unknown }[] = [];
  /** #229: createSession is refused with this (the center's refusal of the repository). */
  createRepoError: { message: string; repoCode: string } | null = null;
  /** #229: each session's `repository` (absent: null, a session before the repositories). */
  sessionRepositories: Record<string, unknown> = {};
  /** #229: each session's `repositoryMigration` by name; null (the default) = a center without the field (the read is rejected). */
  repoMigrations: Record<string, { state: string; reason: string | null }> | null = null;
  /** #229: `publishSessionRepository` is refused with this (the center's refusal); null = it publishes. */
  publishError: { message: string; repoCode: string } | null = null;
  /** #229: while true, `publishSessionRepository` does not answer (the push is going on). */
  publishHold = false;
  /** #229: what each `publishSessionRepository` carried. */
  publishCalls: Record<string, unknown>[] = [];
  /** #229: `connectGitea` is refused with this; null = it connects. */
  giteaConnectError: { message: string; repoCode: string } | null = null;
  /** #229: `connectGitea` answers with this (the old token could not be removed on the Gitea side). */
  giteaRemaining: { remainingToken: string; message: string } | null = null;
  /** #229: what each `connectGitea` carried (the mock keeps it so that a spec can see it was sent once; the screen must keep none of it). */
  giteaCalls: Record<string, unknown>[] = [];
  /** #229: `startGithubConnect` is refused with this (the GitHub App is not set on the center). */
  githubStartError: string | null = null;
  /** #229: the GitHub flow as `githubConnectStatus` answers it (a spec moves its `state`); null = none (not_found). */
  githubFlow: Record<string, unknown> | null = null;
  /** #229: the installation candidates (of an authorized flow, and of `githubInstallations`). */
  githubCandidates: Record<string, unknown>[] = [];
  /** #229: `githubInstallations` / `addGithubInstallations` are refused with this (e.g. needs_reauth). */
  githubInstallationsError: { message: string; repoCode: string } | null = null;
  githubStatusReads = 0;
  githubCancelled: string[] = [];
  githubCompleted: { flowId?: unknown; connection?: unknown; installationIds: unknown }[] = [];
  /** #229: what `disconnectRepoConnection` answers by id (default: the other side's token was removed too). */
  repoDisconnectResults: Record<string, { remoteToken: string; tokenName?: string | null; message?: string | null }> = {};
  /** What each `createSession` request carried: the `agent` variable (undefined: no such argument) and whether the document names the argument. */
  createRequests: { agent: unknown; documentHasAgent: boolean }[] = [];
  /** W33: what each `setSessionModel` carried. */
  setModelRequests: { name: unknown; model: unknown; restart: unknown; interrupt?: unknown }[] = [];
  /** W33: when set, `setSessionModel` fails with this message (the center's refusal). */
  setModelError: string | null = null;
  /** W38: when set, `setSessionModel` with restart saves but does not re-launch, answering this reason (the center's safety check). */
  setModelRestartRefusal: string | null = null;
  /** W38: the center's common model (claude only): a session without its own model answers it as `effectiveModel`. */
  centerCommonModel: string | null = null;
  /** W38: an older center (before W32): its Session has no `model` / `effectiveModel`, so a session document asking for them fails validation. */
  centerWithoutModel = false;
  /** W44: what each `setSessionAgent` carried. */
  setAgentRequests: { name: unknown; agentId: unknown; acknowledgeNewConversation: unknown }[] = [];
  /** W44: when set, `setSessionAgent` fails with this message (the center's refusal). */
  setAgentError: string | null = null;
  /** Session documents the mock was sent (operation name, and whether it asked for `inputLocked`), validation failures included. */
  sessionDocs: { op: string; withLock: boolean }[] = [];
  /** Inputs the mock center refused because the session's input is held. */
  /** The center has no approval ledger (a version before it): the documents fail GraphQL validation. */
  approvalsUnsupported = false;
  /** UI8: the center has no `protocolFeatures` (a version before C3): the document fails GraphQL validation. */
  protocolFeaturesUnsupported = false;
  /** The center does not say the kind of the caller's key (`centerInfo.clientKind`, a version before it). */
  clientKindUnsupported = false;
  /** `approvalsChanged` was subscribed to while `approvalsUnsupported` / refused: how many times a stream was opened. */
  approvalStreamOpens = 0;
  /** Ids whose next revoke loses to another client (it revoked first): the press answers an error and the ledger says `revoked`. */
  private revokeRace = new Set<string>();
  lanBlockedByRelaunch = false;
  /** What `attach` typed into a pty (the conversation path types nothing). */
  inputs: { session: string; data: string }[] = [];
  /** Attachments: every `session_attach_*` call, what the pick dialog returns, and the paths "saved" so far. */
  attachCalls: { cmd: string; session: string; paths?: string[]; bytes?: number }[] = [];
  pickFiles: string[] = [];
  private attachSeq = 0;
  private listeners = new Map<string, number[]>();
  private nextEventId = 1;
  emitter: Emit = () => {};

  constructor(seed: Seed) {
    this.sessionChanges = seed.sessionChanges ?? {};
    this.requests = structuredClone(seed.requests ?? {});
    this.centerWithoutRequirementId = seed.centerWithoutRequirementId ?? false;
    this.centerWithoutRequestDetail = seed.centerWithoutRequestDetail ?? false;
    this.centerWithoutChangeTitle = seed.centerWithoutChangeTitle ?? false;
    this.centerWithoutChangeStatus = seed.centerWithoutChangeStatus ?? false;
    this.protocolFeaturesUnsupported = seed.protocolFeaturesUnsupported ?? false;
    if (seed.center) Object.assign(this.center, seed.center);
    for (const name of seed.sessions ?? []) {
      const e = this.centerEntry(name, "connected", "https://claude.ai/code/session_" + name);
      this.centerSessions.push(e);
    }
    this.sessionCache = { sessions: this.centerSessions.map((e) => this.toSession(e)), reachable: true, reason: null, rev: 0 };
    this.lanBlockedByRelaunch = seed.lanBlockedByRelaunch ?? false;
    this.update = seed.update;
    this.updateCheckFailures = seed.updateCheckFailures ?? 0;
    this.windowLabel = seed.windowLabel ?? "main";
  }

  private now() {
    return new Date().toISOString();
  }

  private centerEntry(name: string, state: string, sessionUrl: string | null): Record<string, unknown> {
    return { name, path: `/mock/.bantou/${name}`, state, pid: 4300, sessionUrl, startedAt: this.now(), source: "session" };
  }

  private toSession(e: Record<string, unknown>): Session {
    return {
      name: e.name as string,
      state: e.state as Session["state"],
      sessionUrl: (e.sessionUrl as string | null) ?? null,
      source: e.source as Session["source"],
      path: (e.path as string | undefined) ?? null,
      lastError: (e.lastError as string | undefined) ?? null,
      contextUsage: (e.contextUsage as Session["contextUsage"] | undefined) ?? null,
      instructions: (e.instructions as boolean | undefined) ?? false,
      activity: (e.activity as Session["activity"] | undefined) ?? null,
      activityAt: (e.activityAt as string | undefined) ?? null,
      background: (e.background as Session["background"] | undefined) ?? null,
      remote: (e.remote as Session["remote"] | undefined) ?? null,
      auth: (e.auth as Session["auth"] | undefined) ?? null,
      loginUrl: (e.loginUrl as string | undefined) ?? null,
      loginError: (e.loginError as string | undefined) ?? null,
      sleeping: (e.sleeping as boolean | undefined) ?? false,
      inputLocked: (e.inputLocked as boolean | undefined) ?? false,
      ...(e.backgroundKnown !== undefined ? { backgroundKnown: e.backgroundKnown as boolean } : {}),
      ...(e.agent !== undefined ? { agent: e.agent as string } : {}),
      ...(e.capabilities !== undefined ? { capabilities: e.capabilities as Session["capabilities"] } : {}),
      model: (e.model as string | null | undefined) ?? null,
      effectiveModel: (e.model as string | null | undefined) ?? ((e.agent ?? "claude") === "claude" ? this.centerCommonModel : null),
      // W44: the named agent of the session (absent = a center without named agents)
      // W58: like the real center, the kind's default agent has agentId / agentName = the kind's id ("claude" / "codex")
      agentId: (e.agentId as string | undefined) ?? ((e.agent as string | undefined) ?? "claude"),
      agentName: (e.agentName as string | undefined) ?? ((e.agent as string | undefined) ?? "claude"),
      // how the screens show the session: always the conversation (E3a-4)
      view: ((e.view as "conversation" | "terminal" | undefined) ?? "conversation"),
      // AP13-5: the center's model rule (absent = a center before it)
      ...(e.modelSource !== undefined ? { modelId: e.modelId as string | null, modelLabel: (e.modelLabel as string | null | undefined) ?? null, modelListed: (e.modelListed as boolean | null | undefined) ?? null, modelSource: e.modelSource as Session["modelSource"] } : {}),
    };
  }

  /** UI6: the conversation of a `view: conversation` session (the events the center holds, oldest first; `data` = the body without kind / seq / at). */
  conversations: Record<string, { kind: string; seq: number; at: number; data: Record<string, unknown> }[]> = {};
  /** UI6: the asks waiting for an answer (`pendingAsks`), by session. */
  conversationPendingAsks: Record<string, Record<string, unknown>[]> = {};
  /** UI6: what `sendMessage` / `answerAsk` were asked. */
  sendMessageRequests: { session: unknown; text: unknown; attachmentIds?: unknown }[] = [];
  answerAskRequests: { session: unknown; askId: unknown; reply: unknown }[] = [];

  /** UI6: the center adds an event to a session's conversation and feeds the `conversation` subscriptions. */
  conversationPush(session: string, body: Record<string, unknown>) {
    const list = (this.conversations[session] ??= []);
    const { kind, ...data } = body;
    const e = { kind: kind as string, seq: (list.at(-1)?.seq ?? 0) + 1, at: Date.now(), data };
    list.push(e);
    this.feedSubs("Conversation", { conversation: { kind: e.kind, seq: e.seq, at: e.at, sessionId: "sid-" + session, data: e.data } }, session);
  }

  /** The center feeds a live partial (text of a block in progress; `thinking` = the model is thinking). Not kept in the conversation (no seq). */
  conversationPartial(session: string, data: { messageId: string; index: number; textDelta: string; thinking?: boolean }) {
    this.feedSubs("Conversation", { conversation: { kind: "partial", seq: null, at: null, sessionId: "sid-" + session, data } }, session);
  }

  /** The center holds (or releases) the input of `name`. `notify` false: the screen is not told (the hold reached the center first). */
  centerInputLock(name: string, locked: boolean, notify = true) {
    const s = this.centerSessions.find((e) => e.name === name);
    if (s) s.inputLocked = locked;
    if (notify) this.centerSessionsChanged("changed", name);
  }

  /** The center read an auth change from the session's pty: set it and report it like `GET /events` does. */
  centerAuth(name: string, auth: string, loginError: string | null = null) {
    const s = this.centerSessions.find((e) => e.name === name);
    if (s) Object.assign(s, { auth, loginError, ...(auth === "ok" ? { loginUrl: null } : {}) });
    this.centerSessionsChanged("changed", name);
  }

  /** The center no longer lists session `name` (it was stopped / removed there). */
  centerDrop(name: string) {
    this.centerSessions = this.centerSessions.filter((s) => s.name !== name);
  }

  /** The Rust SSE client delivers output chunk `id` of `session` (`text` is encoded as UTF-8, then base64). */
  /** Files released over the window (Tauri drag-drop event; position in physical pixels). */
  fileDrop(paths: string[], x: number, y: number) {
    this.emitter("tauri://drag-drop", { paths, position: { x, y } });
  }

  /** A cap put a question (`approval_request`): the entry is `asked` and `approvalsChanged` reports it. */
  approvalAsk(a: { id: string; session: string; question: string; options: string[]; operation?: string; target?: Record<string, string> }) {
    const entry = {
      operation: "merge",
      target: {},
      digest: `sha256-${a.id}`,
      status: "asked",
      askedAt: new Date().toISOString(),
      option: null,
      resolvedBy: null,
      resolvedAt: null,
      revokedBy: null,
      revokedAt: null,
      withdrawnAt: null,
      ackedAt: null,
      declineReason: null,
      sessionGoneAt: null,
      ...a,
    };
    this.approvals.push(entry);
    this.feedSubs("ApprovalsChanged", { approvalsChanged: { reason: "asked", approval: structuredClone(entry) } });
  }

  /** The ledger entry `id` changed on the center's side (another desktop pressed, the cap acked …): `approvalsChanged` reports it. */
  approvalSet(id: string, patch: Record<string, unknown>) {
    const e = this.approvals.find((x) => x.id === id);
    if (!e) throw new Error(`no approval ${id}`);
    Object.assign(e, patch);
    this.feedSubs("ApprovalsChanged", { approvalsChanged: { reason: e.status, approval: structuredClone(e) } });
  }

  /** The next press on `id` loses: another desktop chose `option` first, without the stream telling this one yet. */
  approvalRaceOnce(id: string, option: string) {
    this.approvalRace.set(id, option);
  }

  /** The next revoke of `id` loses: another client revoked it first, without the stream telling this one yet. */
  approvalRevokeRaceOnce(id: string) {
    this.revokeRace.add(id);
  }

  /** The approval stream drops and reconnects (the client reads the ledger again when it reopens). */
  approvalStreamReopen() {
    this.feedSubs("ApprovalsChanged", undefined, undefined, true);
  }

  /** The center's `GET /events` reported a session change (forwarded by the Rust side). */
  centerSessionsChanged(reason: string | null = "created", name: string | null = null) {
    this.emitter("center-sessions-changed", { reason, name });
    this.feedSubs("SessionsChanged", { sessionsChanged: { reason: reason ?? "changed", name: name ?? "" } });
  }

  /** The center's `GET /events` reported a session's last message of a turn (forwarded by the Rust side). */
  centerSessionMessage(session: string, text: string, at = new Date().toISOString()) {
    this.emitter("center-session-message", { session, text, at });
    this.feedSubs("SessionMessage", { sessionMessage: { session, text, at } });
  }

  /** Push `data` (or, with `complete`, the end of the stream) to the open GraphQL subscriptions of `op` (and of `session`, when given). */
  private feedSubs(op: string, data: unknown, session?: string, complete = false) {
    for (const sub of this.graphqlSubs.values()) {
      if (sub.op !== op || (session !== undefined && sub.session !== session)) continue;
      if (complete) {
        // The server ends the operation: `complete`, then the response body ends (the client opens the stream again).
        sub.send("complete", undefined);
        sub.end();
      } else sub.send("next", { data });
    }
  }

  /** 0.1.111: an agent as the 0.1.111 center lists it (a seed may leave the new fields out). */
  private v2Agent(a: Record<string, unknown>): Record<string, unknown> {
    const ok = a.login === "OK";
    return { loginStatus: ok ? "SIGNED_IN" : "NEEDS_LOGIN", loginReason: ok ? null : "ログインしていない", loginExpiresAt: null, loginHome: "OWN", loginMethod: null, checkedAt: 1, ...(this.agents112 ? { color: "indigo", isNewSessionDefault: false } : {}), ...(this.agentsModel ? { defaultModelId: null, defaultModelUsable: null } : {}), ...structuredClone(a), isDefault: false };
  }
  private static readonly COLORS = ["indigo", "sky", "emerald", "lime", "amber", "orange", "rose", "fuchsia"];
  private nextAgentColor(): string {
    const used = (this.namedAgents ?? []).map((a) => a.color);
    return MockBantou.COLORS.reduce((best, c) => (used.filter((u) => u === c).length < used.filter((u) => u === best).length ? c : best), MockBantou.COLORS[0]!);
  }
  /** 0.1.111: an agent's fields on the center, told by `namedAgentChanged`. */
  centerAgentSet(id: string, patch: Record<string, unknown>) {
    const a = (this.namedAgents ?? []).find((x) => x.id === id);
    if (!a) return;
    Object.assign(a, patch);
    this.centerNamedAgentChanged(id);
  }
  /** 0.1.111: one agent changed on the center (`namedAgentChanged`); `removed` = the agent is gone. */
  centerNamedAgentChanged(id: string, removed = false) {
    if (!this.agentsV2) return;
    const row = removed ? undefined : (this.namedAgents ?? []).find((a) => a.id === id);
    this.feedSubs("NamedAgentChanged", { namedAgentChanged: { id, removed: !row, agent: row ? this.v2Agent(row) : null } });
  }

  /** The own sidecar center was started (Rust `center::CENTER_RUNNING_EVENT`). */
  centerRunning() {
    this.emitter("bantou://center-running", "running");
  }

  /** The machine woke from sleep. */
  osWake() {
    this.emitter("bantou://os-wake", null);
  }

  /** A network interface / address changed. */
  osNetworkChanged() {
    this.emitter("bantou://os-network-changed", null);
  }

  /** Where the mocked desktop would connect: the same rule as `select_target`. */
  private hasCenterTarget() {
    return this.center.enabled || !!this.center.remote;
  }

  /** `session_list` as the Rust side sees it: fails when there is no target or the center does not answer. */
  private fetchCenterList(): Record<string, unknown>[] {
    if (!this.hasCenterTarget()) throw new Error("接続先が無い（center を有効にするか、別ホストの接続設定を貼る）");
    if (!this.centerReachable) throw new Error("center に接続できない: mock");
    if (this.centerUnreachableError) throw new Error(this.centerUnreachableError);
    return this.centerSessions;
  }

  /** Mirror of `session.rs::read_list`: the center's list replaces the cache; when it cannot be asked the old list stays. */
  private readList(): SessionList {
    let next: SessionList;
    try {
      next = { sessions: this.fetchCenterList().map((e) => this.toSession(e)), reachable: true, reason: this.sessionsReason, rev: this.sessionCache.rev };
    } catch (e) {
      next = { sessions: this.sessionCache.sessions, reachable: false, reason: e instanceof Error ? e.message : String(e), rev: this.sessionCache.rev };
    }
    if (JSON.stringify(next) !== JSON.stringify(this.sessionCache)) {
      next.rev += 1;
      this.sessionCache = next;
      this.emitter("bantou://sessions-changed", null);
    }
    return next;
  }

  /** `session_create` on the center: validates, appends to its list and returns the new entry. */
  private createCenterSession(name: string, path?: string | null, agent?: string | null): Record<string, unknown> {
    this.fetchCenterList();
    if (this.centerSessionCreateError) throw new Error(this.centerSessionCreateError);
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("name は英数字と _ - のみ");
    if (this.centerSessions.some((s) => s.name === name)) throw new Error(`name が既に使われている: ${name}`);
    if (path && !path.startsWith("/")) throw new Error("path は絶対パスで指定する");
    const clash = path ? this.centerSessions.find((s) => s.path === path) : undefined;
    if (clash) throw new Error(`path が既に使われている: ${path}（${clash.name as string}）`);
    const e = this.centerEntry(name, this.centerSessionUrl ? "connected" : "starting", this.centerSessionUrl);
    if (agent) {
      const a = this.centerAgents.find((x) => x.id === agent);
      if (!a || a.available !== true) throw new Error(`使えないエージェント: ${agent}`);
      Object.assign(e, { agent, capabilities: a.capabilities });
    }
    if (path) e.path = path;
    else if (this.centerWorkspace) e.path = `${this.centerWorkspace}/${name}`;
    this.centerSessions.push(e);
    return e;
  }

  /** `session_update` on the center: renames and / or changes the folder; the settings key follows the name. */
  private updateCenterSession(name: string, newName?: string | null, path?: string | null): Record<string, unknown> {
    this.fetchCenterList();
    if (this.centerSessionUpdateError) throw new Error(this.centerSessionUpdateError);
    const e = this.centerSessions.find((s) => s.name === name);
    if (!e) throw new Error(`session が無い: ${name}`);
    if (newName && newName !== name) {
      if (!/^[A-Za-z0-9_-]+$/.test(newName)) throw new Error("newName は英数字と _ - のみ");
      if (this.centerSessions.some((s) => s.name === newName)) throw new Error(`name が既に使われている: ${newName}`);
    }
    if (path) {
      if (!path.startsWith("/")) throw new Error("path は絶対パスで指定する");
      const clash = this.centerSessions.find((s) => s.path === path && s !== e);
      if (clash) throw new Error(`path が既に使われている: ${path}（${clash.name as string}）`);
      e.path = path;
    }
    if (newName && newName !== name) {
      e.name = newName;
      if (this.centerSettings[name]) {
        this.centerSettings[newName] = this.centerSettings[name];
        delete this.centerSettings[name];
      }
    }
    return e;
  }

  /** Whether a GraphQL subscription of `op` is open now (e.g. "SessionsChanged"). */
  subscribed(op: string) {
    return [...this.graphqlSubs.values()].some((s) => s.op === op);
  }

  listenerIds(event: string) {
    return this.listeners.get(event) ?? [];
  }

  /** Mirror of `attachment.rs`: type / size refusals, then "save" and type the path into the pty (inputs). */
  /** UI9: `conversation` keeps the saved files as `attached` (id = saved file name) and types nothing into the pty. */
  private attach(session: string, items: { name: string; ext: string | null; big?: boolean }[], conversation = false) {
    const out: { saved: string[]; errors: string[]; attached?: { id: string; name: string; type: string }[] } = conversation ? { saved: [], errors: [], attached: [] } : { saved: [], errors: [] };
    for (const it of items) {
      if (it.big) out.errors.push(`${it.name}: 20MB を超えている（1 枚 20MB まで）`);
      else if (!it.ext) out.errors.push(`${it.name}: 画像の型が違う（png / jpeg / gif / webp のみ）`);
      else {
        const path = `/ws/${session}/attachments/20261104-024500-${String(++this.attachSeq).padStart(2, "0")}.${it.ext}`;
        out.saved.push(path);
        out.attached?.push({ id: path.split("/").pop()!, name: it.name, type: `image/${it.ext === "jpg" ? "jpeg" : it.ext}` });
      }
    }
    if (out.saved.length > 0 && !conversation) {
      const text = ` ${out.saved.join(" ")} `;
      this.inputs.push({ session, data: btoa(text) });
    }
    return out;
  }

  private fileItems(paths: string[]) {
    return paths.map((p) => {
      const name = p.split("/").pop() ?? p;
      const ext = /\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? null;
      return { name, ext, big: name.includes("big") };
    });
  }

  /** A `center_call` (MCP tool) of the old mock: its parsed result; a tool error (`isError`) throws its message. */
  private async centerTool(name: string, toolArgs: Record<string, unknown> = {}): Promise<any> {
    const r = (await this.invoke("center_call", { name, arguments: toolArgs })) as { content: { text: string }[]; isError?: boolean };
    const parsed = JSON.parse(r.content[0].text);
    if (r.isError) throw new Error(typeof parsed?.error === "string" ? parsed.error : r.content[0].text);
    return parsed;
  }

  /** A `Session` as the GraphQL schema answers it: the enum value cannot hold a `-` (`needs-input` → `needs_input`). */
  /** W41: the named-agent mutations, as the center answers them (a duplicate name, a path not found, an agent in use). */
  private async namedAgentOp(op: string, v: Record<string, unknown>): Promise<unknown> {
    // the pasted value is not kept (as the center does not log it)
    this.namedAgentOps.push({ op, vars: structuredClone(op === "SubmitAgentCredential" ? { agentId: v.agentId, credentialLength: String(v.credential).length } : v) });
    const list = this.namedAgents ?? [];
    const rowOf = (a: Record<string, unknown>) => (this.agentsV2 ? this.v2Agent(a) : structuredClone(a));
    const fail = (m: string) => {
      throw new MockGqlError(m, "OPERATION_FAILED");
    };
    if (this.agentOpDelayMs && /^(CreateNamedAgent|UpdateNamedAgent|SetDefaultAgent|DeleteNamedAgentWithHandover)$/.test(op)) await new Promise((r) => setTimeout(r, this.agentOpDelayMs));
    if (this.failNextAgentOp && /^(CreateNamedAgent|UpdateNamedAgent|SetDefaultAgent|DeleteNamedAgentWithHandover)$/.test(op)) {
      const m = this.failNextAgentOp;
      this.failNextAgentOp = null;
      throw new MockGqlError(m, "OPERATION_FAILED", this.failAgentCode ? { agentCode: this.failAgentCode } : {});
    }
    if (op === "CheckAgentExecutable") {
      const ok = !String(v.path).includes("missing");
      return { checkAgentExecutable: { ok, kind: v.kind, resolvedPath: ok ? v.path : null, version: ok ? "9.9.9" : null, reason: ok ? null : "実行 file が見つからない", warning: ok && String(v.path).includes("groupw") ? "path の親の dir に group の書き込み権が在る" : null } };
    }
    if (op === "StartAgentLogin") {
      if (this.agentLoginRefuse) fail(this.agentLoginRefuse);
      const ag = list.find((x) => x.id === v.agentId);
      if (!ag || (ag.isDefault && !this.agentsV2)) return fail("既定の agent は login できない");
      // W75: like the center (and the web's fake), a running attempt of the same agent comes back as is
      if (this.agentLogin && this.agentLogin.agentId === ag.id && ["STARTING", "WAITING_CODE", "WAITING_DEVICE", "VERIFYING"].includes(String(this.agentLogin.state))) return { startAgentLogin: structuredClone(this.agentLogin) };
      const t = Date.now();
      const claude = ag.kind === "claude";
      this.agentLogin = { attemptId: `t${this.namedAgentOps.length}`, agentId: ag.id, kind: ag.kind, state: claude ? "WAITING_CODE" : "WAITING_DEVICE", loginUrl: "https://login.example.invalid/oauth?x=1", deviceCode: claude ? null : "ABCD-1234", reason: null, startedAt: t, expiresAt: t + (claude ? 600_000 : 900_000) };
      const { loginStatus, loginReason } = this.v2Agent(ag);
      this.agentLoginBefore = { loginStatus, loginReason };
      if (this.agentsV2) this.centerAgentSet(String(ag.id), { loginStatus: "IN_PROGRESS", loginReason: null });
      return { startAgentLogin: structuredClone(this.agentLogin) };
    }
    if (op === "AgentLoginAttempt" && this.agentLoginPollFail) fail("center に繋がらない");
    if (op === "AgentLoginAttempt") return { agentLoginAttempt: this.agentLogin && this.agentLogin.attemptId === v.attemptId ? structuredClone(this.agentLogin) : null };
    if (op === "SubmitAgentLoginCode" || op === "CancelAgentLogin") {
      const at = this.agentLogin;
      if (!at || at.attemptId !== v.attemptId) return fail("login の試みが無い");
      if (op === "CancelAgentLogin") Object.assign(at, { state: "CANCELLED", reason: "やめた" });
      else if (v.code === "bad") Object.assign(at, { state: "FAILED", reason: "コードが違う" });
      else at.state = "VERIFYING";
      if (this.agentsV2 && at.state !== "VERIFYING") this.centerAgentSet(String(at.agentId), this.agentLoginBefore);
      return { [op === "CancelAgentLogin" ? "cancelAgentLogin" : "submitAgentLoginCode"]: structuredClone(at) };
    }
    if (op === "SubmitAgentCredential") {
      const ag = list.find((x) => x.id === v.agentId);
      if (!ag) return { submitAgentCredential: { ok: false, reason: "agent が無い", agent: null } };
      if (!this.agentCredentialResult.ok) return { submitAgentCredential: { ...this.agentCredentialResult, agent: null } };
      this.centerAgentSet(String(ag.id), { login: "OK", loginStatus: "SIGNED_IN", loginReason: null, loginHome: "OWN", loginMethod: "TOKEN" });
      return { submitAgentCredential: { ...this.agentCredentialResult, agent: this.v2Agent(ag) } };
    }
    if (op === "CheckAgentLogin") {
      const ag = list.find((x) => x.id === v.agentId);
      if (!ag || (ag.isDefault && !this.agentsV2)) return fail("既定の agent は login を確かめられない");
      return { checkAgentLogin: rowOf(ag) };
    }
    if (op === "CreateNamedAgent") {
      if (list.some((a) => a.name === v.name)) fail(`名前が重複しています: ${v.name}`);
      if (String(v.path ?? "").includes("missing")) fail("path の検査に失敗: 実行 file が見つからない");
      // W73: the center's 50-agent limit (the same as the web's fake: the name "over-limit")
      if (v.name === "over-limit") fail("名前つきの agent は 50 個までしか作れない。使わない agent を外してから作る");
      const a: Record<string, unknown> = { id: `a${list.length}`, name: v.name, kind: v.kind, isDefault: false, path: v.path ?? null, version: v.path ? "9.9.9" : null, versionReason: null, warning: null, login: "UNKNOWN", sessions: [], sessionCount: 0 };
      if (this.agents112) Object.assign(a, { color: v.color ?? this.nextAgentColor(), isNewSessionDefault: list.length === 0 });
      if (this.agentsModel) {
        const k = this.centerAgents.find((x) => x.id === v.kind);
        const ids = ((k?.models as { id: string }[] | undefined) ?? []).map((m) => m.id);
        if (!v.defaultModelId) throw new MockGqlError("defaultModelId が要る", "OPERATION_FAILED", { agentCode: "model_required" });
        if (!ids.includes(String(v.defaultModelId))) throw new MockGqlError("そのモデルは無い", "OPERATION_FAILED", { agentCode: "unknown_model" });
        Object.assign(a, { defaultModelId: v.defaultModelId, defaultModelUsable: true });
      }
      list.push(a);
      this.centerNamedAgentChanged(String(a.id));
      return { createNamedAgent: rowOf(a) };
    }
    if (op === "SetDefaultAgent") {
      const target = v.agentId == null ? null : String(v.agentId);
      if (target && !list.some((x) => x.id === target)) return fail("そのエージェントは無い（外された）");
      const changed: string[] = [];
      for (const x of list) {
        const on = x.id === target;
        if (x.isNewSessionDefault !== on) { x.isNewSessionDefault = on; changed.push(String(x.id)); }
      }
      changed.forEach((id) => this.centerNamedAgentChanged(id));
      return { setDefaultAgent: changed.map((id) => ({ id })) };
    }
    const a = list.find((x) => x.id === v.id);
    if (!a) return fail("agent が無い");
    if (op === "AgentDeleteEstimate" || op === "DeleteNamedAgentWithHandover") {
      const est = () => {
        const ss = a.sessions as string[];
        const others = list.filter((x) => x.id !== a.id);
        const to = others.find((x) => x.isDefault) ?? others[0];
        const deferred = ss.filter((n) => this.deleteRunning.includes(n)).length;
        return { agentId: String(a.id), movingCount: ss.length - deferred, deferredCount: deferred, willBeUnassigned: !to, newDefaultId: to ? String(to.id) : null, newDefaultModelId: to ? ((to.defaultModelId as string | null | undefined) ?? null) : null, moves: [] };
      };
      if (op === "AgentDeleteEstimate") return { agentDeleteEstimate: est() };
      // `deleteDiffer`: the target's model changed after the estimate was shown. `deleteCountDiffer`: a session became running (only the counts change).
      const others = list.filter((x) => x.id !== a.id);
      const target = others.find((x) => x.isDefault) ?? others[0];
      if (this.deleteDiffer && target) { this.deleteDiffer = false; target.defaultModelId = "changed-model"; }
      if (this.deleteCountDiffer) { this.deleteCountDiffer = false; const s0 = (a.sessions as string[]).find((n) => !this.deleteRunning.includes(n)); if (s0) this.deleteRunning.push(s0); }
      const e = est();
      const ex = v.expected as { targetAgentId: string | null; targetModelId: string | null; willBeUnassigned: boolean; movingCount: number; deferredCount: number } | null | undefined;
      if (ex && (ex.targetAgentId !== e.newDefaultId || ex.targetModelId !== e.newDefaultModelId || ex.willBeUnassigned !== e.willBeUnassigned)) {
        return { deleteNamedAgentWithHandover: { executed: false, removed: false, movedCount: 0, deferredCount: 0, differences: [], estimate: e } };
      }
      const differences: string[] = [];
      if (ex && ex.movingCount !== e.movingCount) differences.push(`移す数が見積りと違う（見積り ${ex.movingCount} → 実際 ${e.movingCount}）`);
      if (ex && ex.deferredCount !== e.deferredCount) differences.push(`後から移す数が見積りと違う（見積り ${ex.deferredCount} → 実際 ${e.deferredCount}）`);
      list.splice(list.indexOf(a), 1);
      this.centerNamedAgentChanged(String(a.id), true);
      return { deleteNamedAgentWithHandover: { executed: true, removed: true, movedCount: e.movingCount, deferredCount: e.deferredCount, differences, estimate: e } };
    }
    if (op === "DeleteNamedAgent") {
      if ((a.sessions as string[]).length) fail(`使っている session が在る: ${(a.sessions as string[]).join(", ")}`);
      list.splice(list.indexOf(a), 1);
      this.centerNamedAgentChanged(String(a.id), true);
      return { deleteNamedAgent: true };
    }
    if (v.name) a.name = v.name;
    if (v.clearPath) a.path = null;
    else if (v.path) a.path = v.path;
    if (!("versionReason" in a)) a.versionReason = null;
    if (!("warning" in a)) a.warning = null;
    if (this.agents112 && v.color) a.color = v.color;
    if (this.agentsModel && v.defaultModelId) {
      const k = this.centerAgents.find((x) => x.id === a.kind);
      if (!((k?.models as { id: string }[] | undefined) ?? []).some((m) => m.id === v.defaultModelId)) throw new MockGqlError("そのモデルは無い", "OPERATION_FAILED", { agentCode: "unknown_model" });
      Object.assign(a, { defaultModelId: v.defaultModelId, defaultModelUsable: true });
    }
    if (this.agents112) this.centerNamedAgentChanged(String(a.id));
    return { updateNamedAgent: rowOf(a) };
  }

  private gqlSession(s: unknown): unknown {
    const x = structuredClone(s) as Record<string, unknown>;
    if (x.activity === "needs-input") x.activity = "needs_input";
    if (this.centerWithoutInputLock) delete x.inputLocked;
    if (this.centerWithoutAgents) {
      delete x.agent;
      delete x.capabilities;
    }
    if (this.centerWithoutModel) {
      delete x.model;
      delete x.effectiveModel;
    }
    return x;
  }

  /** Replaces one session's SessionChanges answer (what OpenSpec would list now). */
  setSessionChanges(session: string, reply: SessionChangesReply) {
    this.sessionChanges[session] = reply;
  }

  /** Changes one request in place (what OpenSpec MCP would answer from now on: a status that moved, a new artifact). */
  setRequest(id: string, patch: RequestSeed) {
    this.requests[id] = { ...this.requests[id], ...patch };
  }

  /** Lets the held `deleteSessionRequest` finish. */
  releaseDelete() {
    const release = this.heldDelete;
    if (!release) throw new Error("No held deleteSessionRequest");
    this.heldDelete = null;
    release();
  }

  releaseSessionChanges(session: string) {
    const release = this.heldSessionChanges.get(session);
    if (!release) throw new Error(`No held SessionChanges request for ${session}`);
    this.heldSessionChanges.delete(session);
    release();
  }

  private pluginCatalog() {
    return { catalogId: "c", revision: 1, plugins: structuredClone(this.agentPlugins) };
  }
  /** The answer's `data` of one GraphQL query / mutation (`ui/api/graphql-docs.ts`), by operation name. A refusal throws (it becomes `errors`). */
  /** #229: the repository connections of the center (GitHub's device flow and Gitea's password are stood in for by the fields above). */
  private repoOp(op: string, v: Record<string, unknown>): unknown {
    const field = op[0]!.toLowerCase() + op.slice(1);
    if (!this.repoConnections) throw new MockGqlError(`Cannot query field "${field}" on type "${/^(RepoConnections|RepoConnectionRepos|GithubConnectStatus|GithubInstallations)$/.test(op) ? "Query" : "Mutation"}".`, "GRAPHQL_VALIDATION_FAILED");
    const refuse = (e: { message: string; repoCode: string }): never => {
      throw new MockGqlError(e.message, "OPERATION_FAILED", { repoCode: e.repoCode });
    };
    const flowAnswer = () => {
      const f = this.githubFlow!;
      return { userCode: null, verificationUri: null, login: null, message: null, ...structuredClone(f), installations: f.state === "authorized" ? structuredClone(this.githubCandidates) : null };
    };
    const connect = (ids: string[]) =>
      ids.map((id) => {
        const c = this.githubCandidates.find((x) => x.installationId === id);
        if (!c) return refuse({ message: "選んだ installation が見えない（org への install が済んでいるか確かめる）", repoCode: "not_found" });
        if (!c.acceptable) return refuse({ message: `${c.login}: ${c.reason}`, repoCode: "forbidden" });
        const row = { id: (c.connection as string | null) ?? `gh-${c.login}`, kind: "github", label: c.login, baseUrl: "https://github.com", owners: [c.login], state: "ok", reason: null };
        this.repoConnections = [...this.repoConnections!.filter((x) => x.id !== row.id), row];
        c.connection = row.id;
        return structuredClone(row);
      });
    switch (op) {
      case "RepoConnections":
        return { repoConnections: structuredClone(this.repoConnections) };
      case "RepoConnectionRepos": {
        const r = this.repoRepos[v.connection as string] ?? [];
        if (!Array.isArray(r)) return refuse(r);
        return { repoConnectionRepos: structuredClone(r) };
      }
      case "ConnectGitea": {
        this.giteaCalls.push(structuredClone(v));
        if (this.giteaConnectError) return refuse(this.giteaConnectError);
        const host = String(v.baseUrl).replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        const row = { id: `gitea-${v.username}`, kind: "gitea", label: `${v.username}@${host}`, baseUrl: v.baseUrl, owners: [v.username], state: "ok", reason: null };
        this.repoConnections = [...this.repoConnections.filter((x) => x.id !== row.id), row];
        return { connectGitea: { connection: structuredClone(row), remainingToken: this.giteaRemaining?.remainingToken ?? null, message: this.giteaRemaining?.message ?? null } };
      }
      case "DisconnectRepoConnection": {
        const had = this.repoConnections.some((c) => c.id === v.id);
        this.repoConnections = this.repoConnections.filter((c) => c.id !== v.id);
        const r = this.repoDisconnectResults[v.id as string] ?? { remoteToken: "deleted" };
        return { disconnectRepoConnection: { id: v.id, removed: had, remoteToken: r.remoteToken, tokenName: r.tokenName ?? null, message: r.message ?? null } };
      }
      case "StartGithubConnect":
        if (this.githubStartError) return refuse({ message: this.githubStartError, repoCode: "failed" });
        this.githubFlow = { flowId: `flow-${Date.now()}`, state: "waiting", userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device", expiresAt: Date.now() + 900_000, installUrl: "https://github.com/apps/bantou-e2e/installations/new" };
        return { startGithubConnect: flowAnswer() };
      case "GithubConnectStatus":
        this.githubStatusReads++;
        if (!this.githubFlow || this.githubFlow.flowId !== v.flowId) return refuse({ message: "接続の流れが無い（期限切れ・取り消し・center の再起動）", repoCode: "not_found" });
        return { githubConnectStatus: flowAnswer() };
      case "CompleteGithubConnect": {
        if (!this.githubFlow || this.githubFlow.flowId !== v.flowId) return refuse({ message: "接続の流れが無い（期限切れ・取り消し・center の再起動）", repoCode: "not_found" });
        this.githubCompleted.push({ flowId: v.flowId, installationIds: v.installationIds });
        const rows = connect(v.installationIds as string[]);
        this.githubFlow = null;
        return { completeGithubConnect: rows };
      }
      case "CancelGithubConnect": {
        this.githubCancelled.push(v.flowId as string);
        const had = this.githubFlow?.flowId === v.flowId;
        if (had) this.githubFlow = null;
        return { cancelGithubConnect: had };
      }
      case "GithubInstallations":
        if (this.githubInstallationsError) return refuse(this.githubInstallationsError);
        return { githubInstallations: { login: "alice", installUrl: "https://github.com/apps/bantou-e2e/installations/new", installations: structuredClone(this.githubCandidates) } };
      case "AddGithubInstallations":
        if (this.githubInstallationsError) return refuse(this.githubInstallationsError);
        this.githubCompleted.push({ connection: v.connection, installationIds: v.installationIds });
        return { addGithubInstallations: connect(v.installationIds as string[]) };
    }
    throw new Error(`mock: no repository operation ${op}`);
  }

  private async graphqlOperation(op: string, v: Record<string, unknown>): Promise<unknown> {
    const name = v.name as string;
    switch (op) {
      case "ConversationPage": {
        const session = v.session as string;
        const list = this.conversations[session] ?? [];
        return {
          conversationPage: {
            events: list.map((e) => ({ kind: e.kind, seq: e.seq, at: e.at, sessionId: "sid-" + session, data: e.data })),
            oldestSeq: list[0]?.seq ?? 0,
            headSeq: list.at(-1)?.seq ?? 0,
            epoch: "e2e-epoch",
            hasOlder: false,
            truncatedBefore: false,
            partial: [],
          },
        };
      }
      case "PendingAsks":
        return { pendingAsks: (this.conversationPendingAsks[v.session as string] ?? []).map((a) => { const { askId, ...data } = a; return { askId, data }; }) };
      case "SendMessage": {
        this.sendMessageRequests.push({ session: v.session, text: v.text, ...(v.attachmentIds != null ? { attachmentIds: v.attachmentIds } : {}) });
        this.conversationPush(v.session as string, { kind: "user_message", text: v.text, from: { kind: "desktop", id: "desktop-1" }, queued: false });
        return { sendMessage: { result: "ok" } };
      }
      case "Interrupt":
        return { interrupt: true };
      case "AnswerAsk": {
        this.answerAskRequests.push({ session: v.session, askId: v.askId, reply: v.reply });
        return { answerAsk: { result: "ok", decision: null, by: null, message: null } };
      }
      case "Sessions": {
        const l = (await this.invoke("refresh_sessions", {})) as SessionList;
        return { sessions: { reachable: l.reachable, reason: l.reason, sessions: l.sessions.map((s) => this.gqlSession(s)) } };
      }
      case "SessionChanges": {
        const session = v.session as string;
        const reply = this.sessionChanges[session];
        this.sessionChangesRequests.push(session);
        if (reply?.held) await new Promise<void>((resolve) => this.heldSessionChanges.set(session, resolve));
        this.sessionChangesResponses.push(session);
        if (reply?.error !== undefined) throw new Error(reply.error);
        if (reply?.rows) {
          return { sessionChanges: reply.rows.map((r) => ({ name: r.name, ...(this.centerWithoutRequirementId ? {} : { requirementId: r.id }), ...(r.title ? { title: r.title } : {}), ...(r.status ? { status: r.status } : {}) })) };
        }
        return {
          sessionChanges: (reply?.names ?? []).map((name) => ({
            name,
            ...(this.centerWithoutRequirementId ? {} : { requirementId: reply?.ids?.[name] ?? `req-${name}` }),
            ...(reply?.titles?.[name] ? { title: reply.titles[name] } : {}),
            ...(!this.centerWithoutChangeStatus && reply?.statuses?.[name] ? { status: reply.statuses[name] } : {}),
          })),
        };
      }
      case "SessionRequest": {
        const id = v.id as string;
        this.requestReads.push(id);
        const r = this.requests[id] ?? {};
        if (r.readError) throw new MockGqlError(r.readError.message, r.readError.code);
        const hasArtifacts = r.artifacts !== undefined;
        return {
          sessionRequest: {
            id,
            title: r.title === undefined ? `依頼 ${id}` : r.title,
            lane: r.lane === undefined ? "todo" : r.lane,
            project: r.project === undefined ? "" : r.project,
            kind: r.kind === undefined ? "" : r.kind,
            protocol: r.protocol === undefined ? null : r.protocol,
            tags: r.tags === undefined ? [] : r.tags,
            change: r.change === undefined ? null : r.change,
            updatedAt: r.updatedAt === undefined ? "2026-12-01T09:30:00.000Z" : r.updatedAt,
            body: r.body === undefined ? "本文です。" : r.body,
            artifacts: hasArtifacts ? (r.artifacts ?? null) && r.artifacts!.map((a) => ({ capability: null, ...a, approval: a.approval ? { approvedAt: null, ...a.approval } : { approved: false, approvedAt: null } })) : [],
            missingSources: (r.missingSources ?? []).map((m) => ({ artifact: null, service: null, detail: null, ...m })),
            deletable: r.deletable ?? (r.lane === undefined || r.lane === "todo" || r.lane === "draft"),
          },
        };
      }
      case "SessionRequestArtifact": {
        const id = v.id as string;
        const key = v.capability ? `${v.name}:${v.capability}` : (v.name as string);
        this.artifactReads.push(`${id}/${key}`);
        const c = this.requests[id]?.contents?.[key];
        if (typeof c === "object") throw new MockGqlError(c.error, "EXTERNAL_UNAVAILABLE");
        if (c === undefined) throw new MockGqlError(`成果物 ${key} は依頼に無い`, "BAD_USER_INPUT");
        return { sessionRequestArtifact: { name: v.name, capability: v.capability ?? null, content: c } };
      }
      case "DeleteSessionRequest": {
        const id = v.id as string;
        this.deleteCalls.push(id);
        const r = this.requests[id] ?? {};
        if (r.deleteHeld) await new Promise<void>((resolve) => (this.heldDelete = resolve));
        if (r.deleteNoAnswer) throw new Error("つながらない: connection reset");
        if (r.deleteError) throw new MockGqlError(r.deleteError.message, r.deleteError.code, { reason: r.deleteError.reason, missing: r.deleteError.missing });
        // the request (and its change) is gone from every session's list from now on
        for (const reply of Object.values(this.sessionChanges)) {
          if (reply.rows) reply.rows = reply.rows.filter((r) => r.id !== id);
          const gone = (reply.names ?? []).filter((n) => (reply.ids?.[n] ?? `req-${n}`) === id);
          if (gone.length) reply.names = (reply.names ?? []).filter((n) => !gone.includes(n));
        }
        return { deleteSessionRequest: { id, title: r.title ?? `依頼 ${id}`, change: r.change ?? null } };
      }
      case "ServerMaxParallel":
      case "SetServerMaxParallel": {
        if (this.serverMaxParallelUnsupported) throw new MockGqlError('Cannot query field "serverMaxParallel" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        if (op === "ServerMaxParallel") {
          this.serverMaxParallelReads++;
          if (this.serverMaxParallelReadDelayMs > 0) await new Promise((r) => setTimeout(r, this.serverMaxParallelReadDelayMs));
          if (this.serverMaxParallelReadError) throw new Error(this.serverMaxParallelReadError);
          return { serverMaxParallel: { brokerError: this.serverMaxParallelBrokerError, servers: structuredClone(this.serverMaxParallel) } };
        }
        const server = String(v.server);
        const maxParallel = (v.maxParallel ?? null) as number | null;
        this.serverMaxParallelSetArgs.push({ server, maxParallel });
        const delay = this.serverMaxParallelSetDelayByServer[server] ?? this.serverMaxParallelSetDelayMs;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        if (this.serverMaxParallelSetError) throw new Error(this.serverMaxParallelSetError);
        if (maxParallel !== null && (maxParallel < 1 || maxParallel > 32)) throw new Error("同時実行数は 1〜32 の整数");
        const row = this.serverMaxParallel.find((r) => r.name === server) as { connected: boolean; supported: boolean; maxParallel: { setting: number | null; default: number; effective: number } | null } | undefined;
        if (!row || !row.connected) throw new Error(`server ${server} につながっていない`);
        if (!row.supported || !row.maxParallel) throw new Error(`server ${server} は版が古く同時実行数を変えられない`);
        if (this.serverMaxParallelRefusal) {
          if (this.serverMaxParallelRefusalState) row.maxParallel = structuredClone(this.serverMaxParallelRefusalState);
          return { setServerMaxParallel: { server, ok: false, error: this.serverMaxParallelRefusal, maxParallel: structuredClone(row.maxParallel) } };
        }
        row.maxParallel = { ...row.maxParallel, setting: maxParallel, effective: maxParallel ?? row.maxParallel.default };
        if (this.serverMaxParallelOkWithoutValue) return { setServerMaxParallel: { server, ok: true, error: null, maxParallel: null } };
        return { setServerMaxParallel: { server, ok: true, error: null, maxParallel: structuredClone(row.maxParallel) } };
      }
      case "CenterUpdate":
      case "CheckCenterUpdate":
      case "StartCenterUpdate": {
        if (this.centerUpdateUnsupported) throw new MockGqlError('Cannot query field "centerUpdate" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        this.centerUpdateCalls.push(op === "StartCenterUpdate" ? `${op}:${String(v.version)}` : op);
        if (op === "CheckCenterUpdate") Object.assign(this.centerUpdate, this.centerUpdateCheckResult);
        if (op === "StartCenterUpdate") {
          this.centerUpdateStartArgs.push({ version: String(v.version), host: String(v.host), acknowledgedSessions: v.acknowledgedSessions as string[] });
          const names = (this.centerUpdate.workingSessions as { name: string }[]).map((w) => w.name);
          // What the center does: another host, or a working session that was not acknowledged, is refused
          if (v.host !== this.centerUpdate.host) throw new Error("つないでいる center が替わりました。もう一度確かめてください");
          const extra = names.filter((n) => !(v.acknowledgedSessions as string[]).includes(n));
          if (extra.length > 0) throw new Error(`確かめた後に作業中の session が増えました: ${extra.join(", ")}。もう一度確かめてください`);
          if (this.centerUpdateStartRefusal) throw new Error(this.centerUpdateStartRefusal);
          Object.assign(this.centerUpdate, this.centerUpdateStartResult);
          return { startCenterUpdate: { accepted: true } };
        }
        const u = structuredClone(this.centerUpdate);
        if (u.state === "available") u.available = true;
        if (op === "CenterUpdate" && this.centerUpdateReadDelayMs > 0) await new Promise((r) => setTimeout(r, this.centerUpdateReadDelayMs));
        return op === "CenterUpdate" ? { centerUpdate: u } : { checkCenterUpdate: u };
      }
      case "SessionAgentInstructions":
        return { sessionSettings: { agentInstructions: ((await this.invoke("session_get_settings", { name })) as Record<string, unknown>).agentInstructions ?? null } };
      case "SetSessionAgentInstructions": {
        // merges by agent id like the center (null / "" removes that agent's text; an empty map removes the item)
        const cur = ((await this.invoke("session_get_settings", { name })) as Record<string, unknown>).agentInstructions as Record<string, unknown> | undefined;
        const input = ((v.settings ?? {}) as { agentInstructions?: Record<string, unknown> | null }).agentInstructions ?? {};
        const merged = Object.fromEntries(Object.entries({ ...(cur ?? {}), ...input }).filter(([, t]) => typeof t === "string" && t !== ""));
        const saved = (await this.invoke("session_update_settings", { name, settings: { agentInstructions: Object.keys(merged).length ? merged : null } })) as Record<string, unknown>;
        return { updateSessionSettings: { agentInstructions: saved.agentInstructions ?? null } };
      }
      case "SessionSettings":
        return { sessionSettings: await this.invoke("session_get_settings", { name }) };
      case "CenterInfo":
        return { centerInfo: { workspace: ((await this.invoke("session_path_hints", {})) as { workspace: string | null }).workspace } };
      case "CenterSettings": {
        const r = await this.centerTool("center_settings_get");
        return { centerSettings: r.settings };
      }
      case "UpdateCenterSettings":
        return { updateCenterSettings: (await this.centerTool("center_settings_update", { settings: v.settings }) ).settings };
      case "Remotes":
        if (this.centerRemotesHold) {
          this.centerRemotesPending++;
          while (this.centerRemotesHold) await new Promise((r) => setTimeout(r, 50));
          this.centerRemotesPending--;
        }
        return { remotes: (await this.centerTool("remote_list")).map((r: Record<string, unknown>) => ({ session: null, model: null, finishedAt: null, ...r })) };
      case "Servers":
        return {
          servers: (await this.centerTool("server_list")).map((s: Record<string, unknown>) => ({ name: s.name, host: s.host ?? null, protocol: s.protocol ?? null, lastSeen: s.last_seen ?? null })),
        };
      case "RcStatus":
        return { rcStatus: (await this.centerTool("rc_list")).map((r: Record<string, unknown>) => ({ lastError: null, ...r })) };
      case "RemoteAgentServers":
        this.remoteServersReads++;
        if (!this.remoteAgentServers) throw new MockGqlError('Cannot query field "remoteAgentServers" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        if (this.remoteServersError) throw new MockGqlError(this.remoteServersError, "INTERNAL");
        return { remoteAgentServers: { brokerError: null, servers: structuredClone(this.remoteAgentServers) } };
      case "SessionRemoteAgents":
        if (!this.remoteAgentServers) throw new MockGqlError('Cannot query field "remoteAgents" on type "Session".', "GRAPHQL_VALIDATION_FAILED");
        return { session: { name: v.name as string, remoteAgents: structuredClone(this.remoteSelections[v.name as string] ?? []) } };
      case "SetRemoteAgent": {
        this.setRemoteRequests.push({ ...v });
        if (this.remoteSetNetworkDown) throw new Error("Failed to fetch");
        if (this.remoteSetError) throw new MockGqlError(this.remoteSetError, "OPERATION_FAILED");
        const sess = v.session as string;
        const sel = { server: v.server as string, pluginId: v.pluginId as string, modelId: v.modelId as string, state: "usable", message: null };
        this.remoteSelections[sess] = [...(this.remoteSelections[sess] ?? []).filter((r) => r.server !== sel.server), sel];
        return { setRemoteAgent: structuredClone(this.remoteSelections[sess]) };
      }
      case "RemoveRemoteAgent": {
        const sess = v.session as string;
        this.remoteSelections[sess] = (this.remoteSelections[sess] ?? []).filter((r) => r.server !== v.server);
        return { removeRemoteAgent: structuredClone(this.remoteSelections[sess]) };
      }
      case "Agents":
        if (this.centerWithoutAgents) throw new MockGqlError('Cannot query field "agents" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        return { agents: structuredClone(this.centerAgents) };
      case "AgentModels":
        if (this.centerWithoutAgents) throw new MockGqlError('Cannot query field "agents" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        return { agents: this.centerAgents.map((a) => ({ id: a.id, label: a.label, models: ["sonnet", "opus", "gpt-5"].map((id) => ({ id, label: id })), recommendedModelId: null, catalogAvailable: true, catalogReason: null, ...structuredClone(a) })) };
      case "AgentLoginKinds":
        // a row without `login` is a kind with a login (the older specs keep their screen)
        if (this.centerWithoutAgents) throw new MockGqlError('Cannot query field "agents" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        return { agents: this.centerAgents.map((a) => ({ id: a.id, login: a.login !== false })) };
      case "NamedAgents":
        if (!this.namedAgents) throw new MockGqlError('Cannot query field "namedAgents" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        if (this.namedAgentsDelayMs) await new Promise((r) => setTimeout(r, this.namedAgentsDelayMs));
        return { namedAgents: this.namedAgents.map((a) => (this.agentsV2 ? this.v2Agent(a) : structuredClone(a))) };
      case "CreateNamedAgent":
      case "SetDefaultAgent":
      case "UpdateNamedAgent":
      case "DeleteNamedAgent":
      case "AgentDeleteEstimate":
      case "DeleteNamedAgentWithHandover":
        if ((op === "AgentDeleteEstimate" || op === "DeleteNamedAgentWithHandover") && !this.agentDelete) throw new MockGqlError(`Cannot query field "${op === "AgentDeleteEstimate" ? "agentDeleteEstimate" : "deleteNamedAgentWithHandover"}" on type "${op === "AgentDeleteEstimate" ? "Query" : "Mutation"}".`, "GRAPHQL_VALIDATION_FAILED");
        return await this.namedAgentOp(op, v);
      case "CheckAgentExecutable":
        return await this.namedAgentOp(op, v);
      case "SubmitAgentCredential":
        if (!this.agentsV2) throw new MockGqlError('Cannot query field "submitAgentCredential" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
        while (this.agentCredentialHold) await new Promise((r) => setTimeout(r, 20));
        return await this.namedAgentOp(op, v);
      case "StartAgentLogin":
      case "AgentLoginAttempt":
      case "SubmitAgentLoginCode":
      case "CancelAgentLogin":
      case "CheckAgentLogin":
        if (!this.agentLoginSupported) throw new MockGqlError(`Cannot query field "${op[0].toLowerCase() + op.slice(1)}" on type "Mutation".`, "GRAPHQL_VALIDATION_FAILED");
        return await this.namedAgentOp(op, v);
      case "RepoConnections":
      case "RepoConnectionRepos":
      case "ConnectGitea":
      case "DisconnectRepoConnection":
      case "StartGithubConnect":
      case "GithubConnectStatus":
      case "CompleteGithubConnect":
      case "CancelGithubConnect":
      case "GithubInstallations":
      case "AddGithubInstallations":
        return this.repoOp(op, v);
      case "SessionMigrations":
        if (!this.repoMigrations) throw new MockGqlError('Cannot query field "repositoryMigration" on type "Session".', "GRAPHQL_VALIDATION_FAILED");
        return { sessions: { sessions: Object.entries(this.repoMigrations).map(([name, repositoryMigration]) => ({ name, repositoryMigration: structuredClone(repositoryMigration) })) } };
      case "PublishSessionRepository": {
        if (!this.repoConnections) throw new MockGqlError('Cannot query field "publishSessionRepository" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
        this.publishCalls.push(structuredClone(v));
        while (this.publishHold) await new Promise((r) => setTimeout(r, 20));
        if (this.publishError) throw new MockGqlError(this.publishError.message, "OPERATION_FAILED", { repoCode: this.publishError.repoCode });
        const kind = (this.repoConnections.find((c) => c.id === v.connection)?.kind as string | undefined) ?? "gitea";
        this.sessionRepositories[v.name as string] = { layout: 1, ref: { kind, connection: v.connection, owner: v.owner, name: v.repoName } };
        return { publishSessionRepository: { name: v.name, repository: structuredClone(this.sessionRepositories[v.name as string]) } };
      }
      case "SessionRepository":
        if (!this.repoConnections) throw new MockGqlError('Cannot query field "repository" on type "Session".', "GRAPHQL_VALIDATION_FAILED");
        return { session: { name: v.name, repository: this.sessionRepositories[v.name as string] ?? null } };
      case "CreateSession":
        if ("repository" in v && !this.repoConnections) throw new MockGqlError('Unknown argument "repository" on field "Mutation.createSession".', "GRAPHQL_VALIDATION_FAILED");
        this.createRepositories.push({ repository: v.repository, path: v.path });
        if (this.createRepoError) throw new MockGqlError(this.createRepoError.message, "OPERATION_FAILED", { repoCode: this.createRepoError.repoCode });
        if (this.repoConnections) {
          const r = (v.repository ?? { mode: "local" }) as { mode: string; connection?: string; owner?: string; name?: string };
          const kind = r.mode === "local" ? "local" : ((this.repoConnections.find((c) => c.id === r.connection)?.kind as string | undefined) ?? "gitea");
          this.sessionRepositories[v.name as string] = { layout: 1, ref: r.mode === "local" ? { kind, connection: null, owner: null, name: null } : { kind, connection: r.connection, owner: r.owner, name: r.name } };
        }
        this.createRequests.push({ agent: v.agent, documentHasAgent: "agent" in v });
        this.createAgentIds.push(v.agentId);
        if (this.centerWithoutAgents && "agent" in v) throw new MockGqlError('Unknown argument "agent" on field "Mutation.createSession".', "GRAPHQL_VALIDATION_FAILED");
        return { createSession: this.gqlSession(await this.invoke("create_session", { name: v.name, path: v.path ?? null, settings: v.settings ?? null, ...(v.agent ? { agent: v.agent } : {}), ...(v.agentId ? { agent: (this.namedAgents ?? []).find((a) => a.id === v.agentId)?.kind ?? "claude" } : {}) })) };
      case "UpdateSession":
        return { updateSession: this.gqlSession(await this.invoke("session_update", { name, newName: v.newName ?? null, path: v.path ?? null, moveDir: v.move ?? null })) };
      case "SleepSessionAck":
      case "SleepSession": {
        const s = (await this.invoke("session_sleep", { name, ...(op === "SleepSessionAck" ? { acknowledgeUnknownBackground: v.ack === true } : {}) })) as Session;
        // The mock sleeps at once (the center would answer `pending` and report the sleep as `sessionsChanged`).
        return { sleepSession: { name: s.name, state: s.state, accepted: true, sleeping: s.sleeping, pending: false } };
      }
      case "WakeSession":
        return { wakeSession: this.gqlSession(await this.invoke("session_wake", { name })) };
      case "UpdateSessionSettings":
        return { updateSessionSettings: await this.invoke("session_update_settings", { name, settings: v.settings }) };
      case "StartSessionLogin":
        return { startSessionLogin: await this.centerTool("session_login", { name }) };
      case "SubmitSessionLoginCode": {
        // A failed login is an `isError` result of the old tool; the schema answers it as data (`ok: false`).
        const r = (await this.invoke("center_call", { name: "session_login_code", arguments: { name, code: v.code } })) as { content: { text: string }[] };
        return { submitSessionLoginCode: JSON.parse(r.content[0].text) };
      }
      case "SetSessionModel": {
        this.setModelRequests.push({ name: v.name, model: v.model, restart: v.restart, interrupt: v.interrupt });
        if (this.setModelError) throw new MockGqlError(this.setModelError, "BAD_USER_INPUT");
        const e = this.centerSessions.find((x) => x.name === name);
        if (!e) throw new MockGqlError(`no such session: ${name}`, "BAD_USER_INPUT");
        // the same checks as the center (W38 L2): the name's characters and at most 200 of them
        const m = (v.model as string | null | undefined) || null;
        if (m !== null && !/^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$/.test(m)) throw new MockGqlError("model は英数字と . _ [ ] - のみ（先頭は - 不可）", "OPERATION_FAILED");
        if (m !== null && m.length > 200) throw new MockGqlError("model の名前が長すぎる（200 文字まで）", "BAD_USER_INPUT");
        e.model = m;
        // the center's answer (W38): re-launched or not, and why not (the model is saved anyway)
        const running = !e.sleeping && (e.state === "connected" || e.state === "starting");
        const asked = v.restart === true;
        const refused = !asked ? null : !running ? "止まっている（次の起動から反映）" : this.setModelRestartRefusal;
        this.centerSessionsChanged("changed", name);
        // R20: a working session is re-launched only with interrupt: true (the user confirmed)
        const reason = refused ?? (asked && e.activity === "working" && v.interrupt !== true ? "作業中。中断して反映するには確認が要る" : null);
        const effectiveModel = m ?? ((e.agent ?? "claude") === "claude" ? this.centerCommonModel : null);
        return { setSessionModel: { name, model: e.model, effectiveModel, modelRestarted: asked ? reason === null : null, modelRestartReason: reason } };
      }
      case "SetSessionAgent": {
        this.setAgentRequests.push({ name: v.name, agentId: v.agentId, acknowledgeNewConversation: v.acknowledgeNewConversation });
        if (!this.namedAgents) throw new MockGqlError('Cannot query field "setSessionAgent" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
        if (this.setAgentError) throw new MockGqlError(this.setAgentError, "OPERATION_FAILED");
        const e = this.centerSessions.find((x) => x.name === name) as (Session & Record<string, unknown>) | undefined;
        const a = this.namedAgents.find((x) => x.id === v.agentId);
        if (!e || !a) throw new MockGqlError(`no such session / agent: ${name} ${String(v.agentId)}`, "OPERATION_FAILED");
        if (a.kind !== (e.agent ?? "claude") && v.acknowledgeNewConversation !== true) throw new MockGqlError("会話は新しく始まる。確認が要る", "OPERATION_FAILED");
        if (a.kind !== (e.agent ?? "claude")) e.model = null;
        e.agent = a.kind as string;
        e.agentId = a.id as string;
        e.agentName = a.name as string;
        return { setSessionAgent: { name, agent: e.agent, agentId: e.agentId, agentName: e.agentName, model: e.model ?? null, state: e.state, sleeping: e.sleeping ?? false } };
      }
      case "StopSession": {
        const e = this.centerSessions.find((x) => x.name === name) as (Session & Record<string, unknown>) | undefined;
        if (!e) throw new MockGqlError(`no such session: ${name}`, "OPERATION_FAILED");
        await this.centerTool("rc_stop", { project: name });
        Object.assign(e, { state: "stopped", pid: null });
        this.centerSessionsChanged("changed", name);
        return { stopSession: true };
      }
      case "RestartSession": {
        if (this.restartFail.includes(name)) throw new MockGqlError(`起こし直せない: ${name}`, "OPERATION_FAILED");
        await this.centerTool("rc_stop", { project: name });
        await this.centerTool("rc_start", { project: name, resume: true });
        return { restartSession: true };
      }
      case "AttachToSession": {
        // The clipboard image: saved on the center, answers its path; the ui then types it (`terminalInput`), so nothing is typed here.
        const session = v.session as string;
        const b64 = v.dataB64 as string;
        const size = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
        this.attachCalls.push({ cmd: "session_attach_bytes", session, bytes: size });
        if (size > 20 * 1024 * 1024) throw new Error("20MB を超えている（1 枚 20MB まで）");
        const ext = String(v.type).replace(/^image\//, "").replace("jpeg", "jpg");
        return { attachToSession: { path: `/ws/${session}/attachments/20261104-024500-${String(++this.attachSeq).padStart(2, "0")}.${ext}`, bytes: size } };
      }
      case "CenterFeatures": {
        if (this.protocolFeaturesUnsupported) throw new MockGqlError('Cannot query field "protocolFeatures" on type "CenterVersion".', "GRAPHQL_VALIDATION_FAILED");
        return { centerVersion: { protocolFeatures: ["conversation-v1"] } };
      }
      case "AgentPluginCatalogSync":
        return { agentPluginCatalogSync: structuredClone(this.agentPluginSync) };
      case "AgentPluginCatalog":
        return { agentPluginCatalog: this.pluginCatalog() };
      case "AddAgentPlugin":
      case "SetAgentPluginEnabled":
      case "RemoveAgentPlugin":
      case "SetAgentPluginExecution": {
        if (this.approvalKeyKind !== "desktop") throw new MockGqlError("書き込みは desktop の種類の鍵だけ", "FORBIDDEN");
        const id = v.pluginId as string;
        if (op === "AddAgentPlugin") this.agentPlugins.push({ pluginId: id, enabled: true, source: v.source, pluginVersion: null, contractVersion: null, execution: null, state: "preparing", lastError: null, models: null, settingsSchema: null, lastCheckAt: null, updateError: null });
        else if (op === "RemoveAgentPlugin") this.agentPlugins = this.agentPlugins.filter((p) => p.pluginId !== id);
        else {
          const p = this.agentPlugins.find((x) => x.pluginId === id);
          if (op === "SetAgentPluginEnabled") p!.enabled = v.enabled;
          else p!.execution = v.execution;
        }
        const key = { AddAgentPlugin: "addAgentPlugin", SetAgentPluginEnabled: "setAgentPluginEnabled", RemoveAgentPlugin: "removeAgentPlugin", SetAgentPluginExecution: "setAgentPluginExecution" }[op];
        return { [key as string]: this.pluginCatalog() };
      }
      case "ApprovalClientKind": {
        if (this.clientKindUnsupported) throw new MockGqlError('Cannot query field "clientKind" on type "CenterInfo".', "GRAPHQL_VALIDATION_FAILED");
        return { centerInfo: { clientKind: this.approvalKeyKind } };
      }
      case "Approvals": {
        if (this.approvalsUnsupported) throw new MockGqlError('Cannot query field "pendingApprovals" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
        const all = structuredClone(this.approvals);
        return { pendingApprovals: all.filter((a) => a.status === "asked"), approvals: all };
      }
      case "ResolveApproval":
      case "RejectApproval":
      case "RevokeApproval": {
        const id = v.id as string;
        this.approvalCalls.push({ op, id, ...(typeof v.option === "string" ? { option: v.option } : {}) });
        if (this.approvalKeyKind !== "desktop") throw new MockGqlError("承認の確定・取り消しは承認用の鍵（desktop の種類）だけが呼べる", "FORBIDDEN");
        const e = this.approvals.find((x) => x.id === id);
        if (!e) throw new MockGqlError(`承認が無い: ${id}`, "NOT_FOUND");
        const now = new Date().toISOString();
        const race = this.approvalRace.get(id);
        if (race !== undefined) {
          this.approvalRace.delete(id);
          Object.assign(e, { status: "approved", option: race, resolvedAt: now, resolvedBy: { kind: "desktop", id: "other-desktop" } });
          throw new MockGqlError(`既に決まっている: ${id}（状態 approved）`, "ALREADY_RESOLVED");
        }
        const me = { kind: "desktop", id: "mock-desktop" };
        if (op === "RevokeApproval" && this.revokeRace.delete(id)) {
          Object.assign(e, { status: "revoked", revokedAt: now, revokedBy: { kind: "desktop", id: "other-desktop" } });
          throw new MockGqlError(`取り消せるのは承認済み（着手後を含む）の件だけ（状態 revoked）`, "OPERATION_FAILED");
        }
        if (op === "RevokeApproval") {
          if (e.status !== "approved" && e.status !== "acted") throw new MockGqlError(`取り消せない状態: ${String(e.status)}`, "OPERATION_FAILED");
          Object.assign(e, { status: "revoked", revokedAt: now, revokedBy: me });
        } else {
          if (e.status !== "asked") throw new MockGqlError(`既に決まっている: ${id}（状態 ${String(e.status)}）`, "ALREADY_RESOLVED");
          if (op === "RejectApproval") Object.assign(e, { status: "rejected", resolvedAt: now, resolvedBy: me });
          else Object.assign(e, { status: "approved", option: v.option, resolvedAt: now, resolvedBy: me });
        }
        this.feedSubs("ApprovalsChanged", { approvalsChanged: { reason: e.status, approval: structuredClone(e) } });
        return { [op === "ResolveApproval" ? "resolveApproval" : op === "RejectApproval" ? "rejectApproval" : "revokeApproval"]: structuredClone(e) };
      }
      default:
        throw new Error(`unknown GraphQL operation: ${op}`);
    }
  }

  invoke(cmd: string, raw: unknown, options?: { headers?: Record<string, string> }): unknown {
    const args = (raw ?? {}) as Record<string, unknown>;
    this.calls.push({ cmd, args: raw instanceof Uint8Array ? { bytes: raw.length } : JSON.parse(JSON.stringify(args)) });
    switch (cmd) {
      case "pick_directory":
        if (this.pickError) throw new Error(this.pickError);
        return this.pickedDirectory;
      case "session_path_hints":
        // Only `workspace` is read (the `CenterInfo` query). Whether this PC's folder dialog applies is decided by the ui from
        // `center_connection` (source "sidecar" = the own center), not answered here.
        return { workspace: this.centerWorkspace };
      case "list_sessions":
        return structuredClone(this.sessionCache);
      case "refresh_sessions":
        return structuredClone(this.readList());
      case "create_session": {
        const name = (args.name as string).trim();
        const s = this.toSession(this.createCenterSession(name, args.path as string | null | undefined, args.agent as string | null | undefined));
        const settings = (args.settings as Record<string, unknown> | null | undefined) ?? {};
        const kept = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== null && v !== ""));
        if (Object.keys(kept).length) this.centerSettings[name] = kept;
        this.readList();
        // The center reports the new session when it lists it, before `createSession` answers (`sessions.ts` publish "created").
        this.feedSubs("SessionsChanged", { sessionsChanged: { reason: "created", name } });
        if (this.centerSessionCreateDelayMs > 0) {
          return new Promise((done) => setTimeout(() => done(structuredClone(s)), this.centerSessionCreateDelayMs));
        }
        return structuredClone(s);
      }
      case "session_update": {
        const e = this.updateCenterSession(
          (args.name as string).trim(),
          args.newName as string | null | undefined,
          args.path as string | null | undefined,
        );
        const s = this.toSession(e);
        this.readList();
        this.feedSubs("SessionsChanged", { sessionsChanged: { reason: "updated", name: s.name } });
        if (this.centerSessionUpdateDelayMs > 0) {
          return new Promise((done) => setTimeout(() => done(structuredClone(s)), this.centerSessionUpdateDelayMs));
        }
        return structuredClone(s);
      }
      case "session_sleep":
      case "session_wake": {
        const name = (args.name as string).trim();
        const e = this.centerSessions.find((x) => x.name === name);
        if (!e) throw new Error(`未定義の session: ${name}`);
        const sleeping = cmd === "session_sleep";
        Object.assign(e, sleeping ? { sleeping: true, state: "stopped", pid: null } : { sleeping: false, state: "connected", pid: 4300 });
        const s = this.toSession(e);
        this.readList();
        // Falling asleep and waking are both reported with the reason "sleep" (`sessions.ts`).
        this.feedSubs("SessionsChanged", { sessionsChanged: { reason: "sleep", name } });
        return structuredClone(s);
      }
      case "session_get_settings": {
        const name = (args.name as string).trim();
        if (this.centerSettings[name]) this.centerSettings[name] = migrateMemory(this.centerSettings[name]);
        return structuredClone(this.centerSettings[name] ?? {});
      }
      case "session_update_settings": {
        if (this.centerSettingsUpdateError) throw new Error(this.centerSettingsUpdateError);
        const name = (args.name as string).trim();
        const next = { ...(this.centerSettings[name] ?? {}) };
        for (const [k, v] of Object.entries(args.settings as Record<string, unknown>)) {
          if (v === null || v === "") delete next[k];
          else next[k] = v;
        }
        if (Object.keys(next).length) this.centerSettings[name] = next;
        else delete this.centerSettings[name];
        return structuredClone(next);
      }
      case "session_attach_bytes": {
        const bytes = raw as Uint8Array;
        const session = options?.headers?.["x-bantou-session"] ?? "";
        this.attachCalls.push({ cmd, session, bytes: bytes.length });
        const png = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50;
        return this.attach(session, [{ name: "クリップボードの画像", ext: png ? "png" : null }]);
      }
      case "session_attach_paths": {
        const session = args.session as string;
        const paths = args.paths as string[];
        this.attachCalls.push({ cmd, session, paths });
        return this.attach(session, this.fileItems(paths), args.conversation === true);
      }
      case "session_attach_pick": {
        const session = args.session as string;
        const paths = this.pickFiles;
        this.pickFiles = [];
        this.attachCalls.push({ cmd, session, paths });
        return paths.length > 0 ? this.attach(session, this.fileItems(paths), args.conversation === true) : { saved: [], errors: [] };
      }
      case "center_get_settings":
        return { ...structuredClone(this.center), bind: this.center.bind || defaultIp(this.localIps) };
      case "center_set_settings":
        if (this.centerSetSettingsError) throw this.centerSetSettingsError;
        this.center = JSON.parse(JSON.stringify(args.settings)) as CenterSettings;
        return structuredClone(this.center);
      case "center_status":
        return {
          state: this.center.enabled && !this.centerNotStarted ? (this.centerAttached ? "attached" : "running") : "stopped",
          pid: this.center.enabled && !this.centerAttached ? 4242 : undefined,
          ...(this.center.enabled && typeof this.centerAttached === "string" ? { error: this.centerAttached } : {}),
          restartCount: 0,
          bindFailed: this.centerBindFailed,
          logs: [],
        };
      case "center_regenerate_token": {
        this.tokenSeq += 1;
        this.center.token = `mock-token-${String(this.tokenSeq).padStart(32, "0")}`;
        return this.center.token;
      }
      case "center_local_ips":
        return [...this.localIps];
      case "center_ip_status": {
        const saved = this.center.bind;
        return {
          ips: [...this.localIps],
          ...(saved ? { saved } : {}),
          defaultIp: defaultIp(this.localIps),
          missing: !!saved && !this.localIps.includes(saved),
        };
      }
      case "center_connect_snippets": {
        const { bind, port, token, kind } = args as { bind: string; port: number; token: string; kind?: string };
        // kind "mcp": the center makes a key of the `mcp` kind (`POST /auth/key`) and the snippets carry it, not the token.
        // A center that does not say `kind: "mcp"` is an old one (it ignored the body): the host app refuses its key.
        if (kind === "mcp" && this.mcpKeyAnswerKind !== "mcp") throw "center の版が古い: MCP 用の鍵（kind: mcp）として出した鍵か確かめられない。center を新しい版にしてから、もう一度作る";
        const key = kind === "mcp" ? `mock-mcp-key-${String(++this.mcpKeysMinted).padStart(20, "0")}` : undefined;
        const host = bind.replace(/^\[|\]$/g, "");
        const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}/mcp`;
        const auth = `Bearer ${key ?? token}`;
        return {
          ...(key ? { key } : {}),
          url,
          mcpJson: JSON.stringify({ mcpServers: { "bantou-center": { type: "http", url, headers: { Authorization: auth } } } }, null, 2),
          claudeCode: `claude mcp add --transport http bantou-center ${url} \\\n  --header 'Authorization: ${auth}'`,
        };
      }
      case "center_connection": {
        // The same order as `center_mcp.rs::select_target`: the own center, then the server (IP), then an old pasted remote.
        const server = this.center.enabled ? undefined : this.center.server;
        // With `server.token` the center is reached with that Bearer; without it, by the key the center hands out (as before).
        const bearer = !!server?.token;
        const remote = this.center.enabled || server ? undefined : this.center.remote;
        const url = server
          ? `http://${server.host}:${server.port ?? 7910}/mcp`
          : remote
            ? remote.url.replace(/\/?$/, "/mcp").replace(/\/mcp\/mcp$/, "/mcp")
            : this.center.enabled
              ? `http://127.0.0.1:${this.center.port}/mcp`
              : undefined;
        if (!url) return { connected: false, lastError: "接続先が無い（center を起動するか、server の IP を入れる）" };
        const source = server ? "server" : remote ? "remote" : "sidecar";
        if (server && !bearer && this.centerKeyRefused) return { url, source, connected: false, lastError: this.centerKeyRefused };
        return this.centerReachable
          ? { url, source, connected: true }
          : { url, source, connected: false, lastError: `${url} に接続できない: mock` };
      }
      case "center_graphql_fetch": {
        // The webview's GraphQL goes through this command (`src/tauri/transport.ts`): the answer comes on the Channel
        // (`onEvent`), in the order head, chunk, end; an unreachable center is one `failed`. The document is told by its
        // operation name (`ui/api/graphql-docs.ts`) and answered with what the old `center_call` / command mocks returned.
        const { id, body, onEvent } = args as unknown as { id: number; body: string; accept?: string; onEvent: { onmessage?: (e: unknown) => void } };
        this.graphqlLive.add(id);
        const send = (e: unknown) => onEvent.onmessage?.(e);
        queueMicrotask(async () => {
          if (!this.graphqlLive.has(id)) return; // cancelled before the answer
          if (!this.centerReachable) {
            this.graphqlLive.delete(id);
            return send({ kind: "failed", message: "center に接続できない: mock" });
          }
          const { query, variables } = JSON.parse(body) as { query: string; variables?: Record<string, unknown> };
          const m = /^\s*(query|mutation|subscription)\s+(\w+)/.exec(query);
          const [kind, op] = [m?.[1], m?.[2] ?? ""];
          // AP14-31: the strict released-center mode. The Node side (e2e/released.ts, exposed by the fixture) validates the document
          // against the v0.1.121 SDL and counts a refusal; the answer is the center's own refusal, the whole document refused.
          const validate = (window as unknown as { __bantouReleasedValidate?: (q: string) => Promise<string[]> }).__bantouReleasedValidate;
          if (validate) {
            const errs = await validate(query);
            if (errs.length) {
              if (!this.graphqlLive.delete(id)) return;
              send({ kind: "head", status: 200, contentType: "application/json" });
              send({ kind: "chunk", text: JSON.stringify({ data: null, errors: errs.map((message) => ({ message, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } })) }) });
              send({ kind: "end" });
              return;
            }
          }
          if (kind === "subscription") {
            const vars = variables ?? {};
            if (op === "NamedAgentChanged" && (!this.agentsV2 || (!this.agents112 && /\bcolor\b/.test(query)) || (!this.agentsModel && /\bdefaultModelId\b/.test(query)))) {
              send({ kind: "head", status: 400, contentType: "application/json" });
              send({ kind: "chunk", text: JSON.stringify({ errors: [{ message: 'Cannot query field "namedAgentChanged" on type "Subscription".', extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] }) });
              send({ kind: "end" });
              this.graphqlLive.delete(id);
              return;
            }
            const emit = (event: string, data: unknown) =>
              send({ kind: "chunk", text: `event: ${event}\n${data === undefined ? "" : `data: ${JSON.stringify(data)}\n`}\n` });
            const end = () => {
              if (!this.graphqlSubs.delete(id)) return;
              this.graphqlLive.delete(id);
              send({ kind: "end" });
            };
            this.graphqlSubs.set(id, { op, session: vars.session as string | undefined, send: emit, end });
            send({ kind: "head", status: 200, contentType: "text/event-stream" });
            return;
          }
          let result: { data: unknown } | { errors: { message: string }[] };
          try {
            if (!this.agents112 && this.namedAgents && (/\bisNewSessionDefault\b/.test(query) || op === "SetDefaultAgent" || (/\bcolor\b/.test(query) && /NamedAgent|CheckAgentLogin/.test(op)))) {
              throw new MockGqlError('Cannot query field "color" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (!this.agentsModel && op !== "RemoteAgentServers" && (/\bdefaultModelId\b|\bdefaultModelUsable\b/.test(query) || op === "AgentModels")) {
              throw new MockGqlError('Cannot query field "defaultModelId" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (!this.agentsV2 && this.namedAgents && /\bloginStatus\b/.test(query) && op !== "SubmitAgentCredential") {
              throw new MockGqlError('Cannot query field "loginStatus" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (op === "SessionChanges" && this.centerWithoutRequirementId && /\brequirementId\b/.test(query)) {
              throw new MockGqlError('Cannot query field "requirementId" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (this.centerWithoutRequestDetail && (op === "SessionRequest" || op === "SessionRequestArtifact" || op === "DeleteSessionRequest")) {
              throw new MockGqlError(`Cannot query field "${op === "DeleteSessionRequest" ? "deleteSessionRequest" : op === "SessionRequest" ? "sessionRequest" : "sessionRequestArtifact"}" on type "${op === "DeleteSessionRequest" ? "Mutation" : "Query"}".`, "GRAPHQL_VALIDATION_FAILED");
            }
            if (op === "SessionChanges" && this.centerWithoutChangeTitle && /\btitle\b/.test(query)) {
              throw new MockGqlError('Cannot query field "title" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (op === "SessionChanges" && (this.centerWithoutChangeStatus || this.centerWithoutChangeTitle) && /\bstatus\b/.test(query)) {
              throw new MockGqlError('Cannot query field "status" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
            }
            if (/\binputLocked\b/.test(query) || /\bsleeping\b/.test(query)) this.sessionDocs.push({ op, withLock: /\binputLocked\b/.test(query) });
            if (this.centerWithoutModel && /\bsleeping\b/.test(query) && /\b(model|effectiveModel)\b/.test(query)) {
              throw new MockGqlError(`Cannot query field "${/\bmodel\b/.test(query) ? "model" : "effectiveModel"}" on type "Session".`, "GRAPHQL_VALIDATION_FAILED");
            }
            if (this.centerWithoutInputLock && /\binputLocked\b/.test(query)) {
              throw new MockGqlError('Cannot query field "inputLocked" on type "Session".', "GRAPHQL_VALIDATION_FAILED");
            }
            result = { data: await this.graphqlOperation(op, variables ?? {}) };
          } catch (e) {
            result = { errors: [{ message: e instanceof Error ? e.message : String(e), ...(e instanceof MockGqlError ? { extensions: { code: e.code, ...e.extra } } : {}) }] };
          }
          if (!this.graphqlLive.delete(id)) return; // cancelled while answering
          send({ kind: "head", status: 200, contentType: "application/json" });
          send({ kind: "chunk", text: JSON.stringify(result) });
          send({ kind: "end" });
        });
        return null;
      }
      case "center_graphql_cancel": {
        const id = (args as { id: number }).id;
        this.graphqlLive.delete(id);
        this.graphqlSubs.delete(id);
        return null;
      }
      case "center_call": {
        const text = (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v, null, 2) }] });
        switch (args.name) {
          case "rc_list":
            return text(this.centerRc);
          case "remote_list":
            return text(this.centerRemotes);
          case "session_list":
            return text(this.fetchCenterList());
          case "center_settings_get":
            if (this.centerCommonSettingsError) throw new Error(this.centerCommonSettingsError);
            this.centerCommonSettings = migrateMemory(this.centerCommonSettings);
            return text({ settings: structuredClone(this.centerCommonSettings) });
          case "center_settings_update": {
            if (this.centerCommonSettingsError) throw new Error(this.centerCommonSettingsError);
            const next = { ...this.centerCommonSettings };
            for (const [k, v] of Object.entries((args.arguments as { settings: Record<string, unknown> }).settings)) {
              if (v === null || v === "") delete next[k];
              else next[k] = v;
            }
            this.centerCommonSettings = next;
            return text({ settings: structuredClone(next) });
          }
          case "session_create":
            return text(this.createCenterSession((args.arguments as { name: string }).name));
          case "session_login": {
            const { name } = args.arguments as { name: string };
            this.loginCalls.push({ tool: "session_login", name });
            const s = this.centerSessions.find((e) => e.name === name);
            if (!s) return { ...text({ error: `未定義の project: ${name}` }), isError: true };
            Object.assign(s, { loginUrl: this.centerLoginUrl, loginError: null });
            this.centerSessionsChanged("changed", name);
            return text({ name, loginUrl: this.centerLoginUrl });
          }
          case "session_login_code": {
            const { name, code } = args.arguments as { name: string; code: string };
            this.loginCalls.push({ tool: "session_login_code", name, code });
            const r = this.centerLoginCodeResult;
            const s = this.centerSessions.find((e) => e.name === name);
            if (s) Object.assign(s, r.ok ? { auth: "ok", loginUrl: null, loginError: null } : { auth: r.auth, loginError: r.error });
            this.centerSessionsChanged("changed", name);
            return { ...text({ name, ...r }), ...(r.ok ? {} : { isError: true }) };
          }
          case "rc_stop":
          case "rc_start": {
            const { project, resume } = args.arguments as { project: string; resume?: boolean };
            this.loginCalls.push({ tool: args.name, name: project, ...(resume !== undefined ? { resume } : {}) });
            const s = this.centerSessions.find((e) => e.name === project);
            if (!s) return { ...text({ error: `未定義の project: ${project}` }), isError: true };
            if (args.name === "rc_start") {
              Object.assign(s, { auth: "ok", loginUrl: null, loginError: null });
              this.centerSessionsChanged("changed", project);
            }
            return text({ project, path: s.path, state: args.name === "rc_stop" ? "stopped" : "starting", pid: null, sessionUrl: null, restarts: 0 });
          }
          case "server_list":
            if (this.centerServersError) throw new Error(this.centerServersError);
            return text(this.centerServers);
          default:
            throw new Error(`unknown tool: ${String(args.name)}`);
        }
      }
      case "plugin:updater|check":
        if (this.updateCheckFailures > 0) {
          this.updateCheckFailures--;
          throw new Error("error sending request for url (https://example.invalid/latest.json)");
        }
        return this.update
          ? {
              rid: 4242,
              currentVersion: this.update.currentVersion ?? "0.0.0",
              version: this.update.version,
              date: null,
              body: this.update.body ?? null,
              rawJson: {},
            }
          : null;
      case "plugin:updater|download_and_install":
      case "relaunch_app":
        return null;
      case "launch_lan_blocked":
        return this.lanBlockedByRelaunch;
      case "plugin:shell|open":
        return null;
      case "plugin:resources|close":
      case "plugin:event|unlisten":
        return null;
      case "plugin:event|listen": {
        const a = args as { event: string; handler: number };
        this.listeners.set(a.event, [...(this.listeners.get(a.event) ?? []), a.handler]);
        return this.nextEventId++;
      }
      default:
        return null;
    }
  }
}

/** This machine's addresses as `center_local_ips` returns them (IPv4 first, then IPv6). */
/** Default IP as the backend picks it: first external IPv4 (private/LAN first), else 127.0.0.1. */
/** The center's migration of the old memory form `{ url, token?, agentId? }` to an MCP server entry (done when it starts). */
function migrateMemory(settings: Record<string, unknown>): Record<string, unknown> {
  const m = settings.memory as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object" || m.type !== undefined || m.command !== undefined || typeof m.url !== "string") return settings;
  const headers: Record<string, string> = {};
  if (typeof m.token === "string" && m.token) headers.Authorization = `Bearer ${m.token}`;
  if (typeof m.agentId === "string" && m.agentId) headers["X-Agent-Id"] = m.agentId;
  return { ...settings, memory: { type: "http", url: m.url, ...(Object.keys(headers).length ? { headers } : {}) } };
}

function defaultIp(ips: string[]): string {
  const ext = ips.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith("127."));
  const lan = ext.find((ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
  return lan ?? ext[0] ?? "127.0.0.1";
}

const MOCK_IPS = ["192.168.1.204", "100.64.0.9", "127.0.0.1", "fd7a::5"];
