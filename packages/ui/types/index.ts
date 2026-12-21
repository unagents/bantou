/** Context usage of a session's claude (center `contextUsage`; GraphQL `ContextUsage`). */
export interface ContextUsage {
  usedTokens: number;
  /** null: the center cannot tell the model's window (then `percent` is null too). */
  windowTokens: number | null;
  percent: number | null;
  updatedAt: string | null;
}

/** A session of the center's `session_list` (GraphQL `Session`). */
export interface Session {
  name: string;
  state: CenterSession["state"] | null;
  sessionUrl: string | null;
  source: CenterSession["source"] | null;
  lastError: string | null;
  /** The folder the session runs in (on the center's host). null: the center sent none. */
  path: string | null;
  /** null: the center has none (not known yet, or an older center). */
  contextUsage: ContextUsage | null;
  /** The session was started with the session instructions (the text itself is not sent). */
  instructions: boolean;
  /** The cap's (the session's claude) own state (`unknown`/null: show nothing). Mirror of `session_list` `activity`: working = the cap itself is busy and cannot react to input, needs-input = waiting for the person's reply, idle = just waiting (whether or not work is going on elsewhere). */
  activity: "working" | "needs-input" | "idle" | "unknown" | null;
  /** When `activity` last changed (ISO string). null: none. */
  activityAt: string | null;
  /** Work going on inside the session apart from the cap's own turn (subagents, background runs). null: the center sent none (older center). */
  background: SessionBackground | null;
  /** The number of background runs is known (false: the agent cannot tell, `background` is 0 / 0 but there may be work). Absent (an older center) = known. */
  backgroundKnown?: boolean;
  /** Work left on remote-caps (`session_list` `remote`). null: the center sent none (older center). */
  remote: SessionRemote | null;
  /** The claude's auth state (null: an older center that does not report it). */
  auth: CenterAuthState | null;
  loginUrl: string | null;
  loginError: string | null;
  /** The session is asleep (its claude is stopped, the conversation is kept; it wakes when opened). false: awake, or an older center. */
  sleeping: boolean;
  /** The center holds the user's input right after the session was woken (false: not held, or an older center). While true, `terminalInput` is refused except terminal auto-replies. */
  inputLocked: boolean;
  /** The agent of the session (`claude`, …). Absent = the center did not return it (older than the agent adapters, or a screen's fixture): the agent is the default one. */
  agent?: string;
  /** W32: the session's own model; null = the agent's default. Absent = the center did not return it (older center). */
  model?: string | null;
  /** W38: the model the next launch really uses (the session's own > the center's common one (claude only) > null = the agent's own default). Absent = older center. */
  effectiveModel?: string | null;
  /** The model's id in the agent's list (the one the launch uses: the session's own, else the agent's definition default). Absent = a center older than the model rule. */
  modelId?: string | null;
  /** The model's display name (absent / null: not in the list now). */
  modelLabel?: string | null;
  /** false: the id is not in the agent's list now (it cannot be chosen). */
  modelListed?: boolean | null;
  /** OVERRIDE: this session's own choice; DEFAULT: the agent's definition default. */
  modelSource?: "OVERRIDE" | "DEFAULT" | null;
  /** W37: the named agent's id (no agentId in the record = the kind's default agent = the kind). Absent = an older center. */
  agentId?: string;
  /** W37: the named agent's name to show (a removed agent shows its id). Absent = an older center. */
  agentName?: string;
  /** What the agent can do; null when the center did not return it (an older center) or, with `agent` returned, when this center cannot run that agent (`lastError` has the reason). */
  capabilities?: SessionCapabilities | null;
  /** C3: how the screens show the session (`conversation`: the conversation view, `terminal`: the terminal). Absent = an older center (terminal). */
  view?: "conversation" | "terminal";
}

/** The agent's abilities the screens use (`Session.capabilities`). */
export interface SessionCapabilities {
  label: string;
  remoteUrl: boolean;
  backgroundCount: boolean;
  /** The agent has an output style (false: the screens disable the item). */
  outputStyle: boolean;
  /** `every-launch` | `frozen-at-conversation-start` */
  instructions: string;
  /** The temporary chat can be used (absent: a center that does not tell it). */
  tempChat?: boolean;
  /** Examples of the agent's model names, "、"-separated (null / absent: none known). */
  modelExample?: string | null;
}

/** `session_list[].background` of the center: subagents and background runs (shell / monitor / workflow …) still going on in the session. */
export interface SessionBackground {
  subagents: number;
  tasks: number;
}

/**
 * The cap's state shown on the side menu (`unknown`: the state cannot be read; not counted in any chip), apart from the "work in progress" mark (`SessionGroup.progress`).
 * working = the cap itself is busy and cannot react to input / needs-input = waiting for a reply / idle = just waiting.
 */
export type SessionActivity = "working" | "needs-input" | "idle" | "unknown" | "remote-unreachable" | "remote-lost" | "remote-stopped";

/** A remote-cap whose server does not answer (`lastOkAt`: the last answer, ISO; null: none yet) or that the server reported lost (`at`: when, ISO). `server` is the center's label for the server. */
export interface RemoteIssue {
  server: string;
  remoteId: string;
  lastOkAt?: string | null;
  at?: string;
  /** `stopped` only: failed = a task failed / no_result = the cap stopped without the task's result. */
  kind?: "failed" | "no_result";
  taskId?: string;
  detail?: string;
}

/** The center's `session_list[].remote`. */
export interface SessionRemote {
  running: number;
  waitingReply: number;
  /** Caps whose server does not answer (absent: none). */
  unreachable?: RemoteIssue[];
  /** Caps the server reported lost (absent: none). */
  lost?: RemoteIssue[];
  /** Caps that stopped (a task failed / the cap stopped without a result) and the master-cap has not handled yet; gone when it sends the next instruction or closes the cap (absent: none). */
  stopped?: RemoteIssue[];
}

/** What the add dialog needs for the folder field (built in `api/sessions.ts` from `centerInfo` and the connection). */
export interface SessionPathHints {
  /** The center's default parent folder (`<workspace>/<name>` is the default path). null: unknown / not set / an older center. */
  workspace: string | null;
  /** This PC's folder dialog applies (own sidecar center, macOS / Windows). */
  canPick: boolean;
}

/**
 * Project (= session) settings kept by the center (`settings` of `session_settings_get`). `instructions`,
 * `addDirs`, `outputStyle`, and `servers`; the center keeps items this desktop does not know and returns them as they are.
 * In an update, `null` removes an item.
 */
export interface ProjectSettings {
  /** Appended to master-cap's system prompt (`claude --append-system-prompt`). */
  instructions?: string | null;
  /** Folders master-cap may read and edit besides its own (absolute paths on the center's host). Skills, commands, and agents in their `.claude` load too. */
  addDirs?: string[] | null;
  /** The body (markdown) of claude's output style: the center writes it into the session's folder and selects it with `--settings`. A session's value replaces the center-wide one. */
  outputStyle?: string | null;
  /** Servers the session may use (server names). Absent / null = all (or the center-wide value); `[]` = none. */
  servers?: string[] | null;
  /**
   * Extra MCP servers (name → one entry of Claude Code's mcp.json `mcpServers`: stdio `{ command, args?, env? }`, http / sse
   * `{ type, url, headers? }`, …). Center-wide ones go to every session; a session's entry replaces the center-wide one of the same
   * name, `null` drops it for that session.
   */
  mcpServers?: Record<string, unknown> | null;
  /** The external memory's MCP server (one entry of the same shape). A session's value replaces the center-wide one. */
  memory?: Record<string, unknown> | null;
}

/** The center-wide settings (`center_settings_get`): a session's project settings without `servers` (the servers a session uses are set per session only). */
export type CenterCommonSettings = Omit<ProjectSettings, "servers"> & {
  /**
   * guardrail's openspec schema definitions (name → { schema: schema.yaml text, templates: path under templates/ → content }; not read by
   * bantou). Center-wide only (not in a session's settings). An update merges by name (a definition is replaced as a whole; `templates` may be
   * left out): a name with `null` deletes that schema, `guardrailSchemas: null` deletes all.
   */
  guardrailSchemas?: Record<string, { schema: string; templates?: Record<string, string> } | null> | null;
  /** The openspec-mcp URL (center-wide only; optional). With it the center gives every session the openspec MCP with the schemaSource query on its URL. An update with `""` or `null` deletes it. */
  openspecUrl?: string | null;
  /**
   * Arguments added to the worker's claude (center-wide only; optional): one line of text, kept as written. The center splits it on spaces
   * ('…' and "…" keep one argument) into the launch's `workerArgs`; the server adds them after its extraArgs. An update with `""` or `null` deletes it.
   */
  workerArgs?: string | null;
};

/** The center's list as last fetched (built in `api/sessions.ts` from the GraphQL `sessions`). Memory only. */
export interface SessionList {
  sessions: Session[];
  /** false: the list cannot be trusted at the latest read (the center could not be asked, or it cannot read its records); `sessions` has the older rows. */
  reachable: boolean;
  /** Why the list is not whole: the center could not be asked (`reachable` false), or it could not read some records (also with `reachable` true: those sessions are only missing from the list). See `listIsWhole`. */
  reason: string | null;
  /** Counts the changes of the Rust-side cache; the highest one wins (see `useBoard`). */
  rev: number;
}

/** Mirror of `src-tauri/src/center.rs::CenterSettings`. */
export interface CenterSettings {
  enabled: boolean;
  port: number;
  /** The IP the connection settings name as the URL host (the center itself listens on every address). Absent in the web app (it has no connection snippets). */
  bind?: string;
  /** The one workspace directory (default `~/.bantou`). */
  workspace: string;
  claudePath?: string;
  /** Bearer token the sidecar center requires on /mcp. Minted by the backend when empty. */
  token: string;
  /** Web app only: `token` is returned empty and this says whether one is set. */
  tokenSet?: boolean;
  /** Center on another host, taken from a pasted connection snippet (used instead of the sidecar). */
  remote?: CenterRemote;
  /** Desktop only: the center running as a server (bantou-center) this desktop connects to by IP, when its own center is off. Wins over `remote`. */
  server?: CenterServerTarget;
  /** Web app only: which remote items the backend's env (`CENTER_URL` / `CENTER_TOKEN`) fixes; the screen cannot change them. */
  envLocks?: { remoteUrl: boolean; remoteToken: boolean };
}

/** Mirror of `src-tauri/src/center.rs::CenterServer`. The key the center hands out on the first connection stays in the host app. */
export interface CenterServerTarget {
  /** IP address of the center's host. */
  host: string;
  /** Only when the center's port was changed from the default (7910). */
  port?: number;
  /** Bearer token of the center. Trimmed; absent when empty (the key the center hands out is used then). */
  token?: string;
}

/** Mirror of `src-tauri/src/center.rs::CenterRemote`. */
export interface CenterRemote {
  url: string;
  /** Unset: the snippet had no token (the center answers 401). */
  token?: string;
  /** Web app only: `token` is returned empty and this says whether one is set. */
  tokenSet?: boolean;
}

/** Mirror of `src-tauri/src/center_snippet.rs::ConnectSnippets`. */
export interface CenterConnectSnippets {
  url: string;
  mcpJson: string;
  claudeCode: string;
}

/** Mirror of `src-tauri/src/center.rs::CenterStatus`. */
export interface CenterStatus {
  /** `attached`: a center already runs on this PC's port (bantou-center); none was started and the desktop is connected to that one. */
  state: "stopped" | "running" | "restarting" | "error" | "attached";
  pid?: number;
  error?: string;
  /** Automatic restarts since the last user-driven start. */
  restartCount: number;
  /** Reason of the last unintended exit (exit code / signal). */
  lastExit?: string;
  /** The center could not listen (judged from its log). */
  bindFailed: boolean;
  logs: string[];
}

/** Mirror of `src-tauri/src/center_snippet.rs::IpStatus`. */
export interface CenterIpStatus {
  /** This machine's addresses now. */
  ips: string[];
  /** The saved IP; unset when none is saved. */
  saved?: string;
  /** External IPv4 (LAN first), else 127.0.0.1. */
  defaultIp: string;
  /** The saved IP is not an address of this machine now. */
  missing: boolean;
}

/** Mirror of `src-tauri/src/center_mcp.rs::CenterConnection`. */
export interface CenterConnection {
  /** MCP endpoint in use. Unset: no target (center disabled and no remote). */
  url?: string;
  /** `server`: the center named by IP in the settings (`CenterSettings.server`). */
  source?: "remote" | "sidecar" | "server";
  connected: boolean;
  lastError?: string;
}

/** `rc_list` entry (`packages/center` `RcStatus`, the part shown). */
export interface CenterRcStatus {
  project: string;
  path: string;
  state: "stopped" | "starting" | "connected" | "error";
  pid: number | null;
  sessionUrl: string | null;
  restarts: number;
  lastError?: string;
}

/** `server_list` entry (`packages/center` `ServerListEntry`): a peer registered on the broker with protocol "bantou". `name` is the value `remote_send` takes as `server`. */
export interface CenterServer {
  name: string;
  host: string | null;
  /** Version of protocol "bantou" the peer declares. */
  protocol: string | null;
  last_seen: string | null;
}

/** `remotes` element (center `RemoteRecord`, the part shown): one remote-cap per session × server. A null of the schema is absent here. */
export interface CenterRemoteRecord {
  remote_id: string;
  /** Session (master-cap) that owns this cap. Absent = the old shared cap kept from before. */
  session?: string;
  server: string;
  /** `running` (the worker's ws is connected, up to 15 seconds after it drops, or a write within 60 seconds), or `stopped`. */
  state: "running" | "stopped";
  /** Model given when the cap was created (absent = none). */
  model?: string;
  createdAt: string;
  /** When `stopped`: the time of the last write. */
  finishedAt?: string;
}

/** State machine of the in-app updater (`useUpdater`). Mirrors Cork's `UpdaterState`. */
export type UpdaterState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; update: import("~/tauri").Update; version: string }
  | { kind: "downloading"; version: string; downloaded: number; contentLength: number | null }
  | { kind: "installing"; version: string }
  | { kind: "error"; message: string; version: string | null };

/**
 * The claude's auth state as the center reads it from the pty (`packages/center` `AuthState`):
 * `login_required` = `Please run /login` was shown (OAuth token expired), `keychain_locked` = the login could not be
 * saved (`Couldn't save your login`, the host's keychain is locked).
 */
export type CenterAuthState = "ok" | "login_required" | "keychain_locked";

/** `session_list` / `session_create` entry (`packages/center` `SessionInfo`, the part shown). */
export interface CenterSession {
  name: string;
  state: "stopped" | "starting" | "connected" | "error";
  sessionUrl: string | null;
  source: "config" | "session";
  lastError?: string;
  contextUsage?: ContextUsage | null;
  instructions?: boolean;
  auth: CenterAuthState;
  loginUrl: string | null;
  loginError: string | null;
  sleeping?: boolean;
}

/** `session_login` result: the URL the user opens in a browser to get the code. */
export interface CenterLoginStart {
  name: string;
  /** null: the URL could not be read from the screen, but claude waits for a code (the URL is on the session's terminal). */
  loginUrl: string | null;
}

/** `session_login_code` result. `error`: `Invalid code` or `Couldn't save your login` (keychain locked). */
export interface CenterLoginCode {
  name: string;
  ok: boolean;
  auth: CenterAuthState;
  error: string | null;
  /** Why it failed (null when `ok`). Absent on a center that does not return it: then compare `error`. */
  reason?: CenterLoginFailureKind | null;
}

export type CenterLoginFailureKind = "invalid_code" | "save_failed" | "other";

export type CenterUpdateState = "idle" | "checking" | "available" | "updating" | "succeeded" | "failed";
export type CenterUpdateWorkingState = "working" | "needs_input" | "unknown" | "remote";
/** `centerUpdate` of the center's GraphQL. */
export interface CenterUpdate {
  currentVersion: string;
  appVersion: string | null;
  latestVersion: string | null;
  checkedAt: string | null;
  state: CenterUpdateState;
  step: string | null;
  message: string | null;
  canUpdate: boolean;
  canUpdateReason: string | null;
  host: string;
  workingSessions: { name: string; state: CenterUpdateWorkingState }[];
  /** A version newer than this center's is known (also while `state` is failed / succeeded: the result and the update button go side by side). */
  available: boolean;
  /** When the result (`state` succeeded / failed) was written (ISO8601); null while there is no result. */
  resultAt: string | null;
}

// -- request detail (the center's `sessionRequest`, `sessionRequestArtifact`, `deleteSessionRequest`) --

/** The approval of one artifact. Shown only with `approved` and a day (`approvedAt`, as written in the document). */
export interface RequestApproval {
  approved: boolean;
  approvedAt?: string | null;
}

/** One artifact of the request's change, in the order of OpenSpec MCP's `status`. */
export interface RequestArtifact {
  name: string;
  /** Which document of a per-capability artifact (specs). null / absent otherwise. */
  capability?: string | null;
  /** OpenSpec MCP's word as it is (`done`, `ready`, `blocked`, …). */
  status: string;
  /** true only when `status` is `done`. */
  present: boolean;
  approval: RequestApproval;
}

/** Information the center could not read. Never shown as "empty". */
export interface RequestMissingSource {
  /** `body`, `artifact`, `history`, … */
  item?: string | null;
  /** The artifact's name on an `artifact` row about one artifact. */
  artifact?: string | null;
  service: string;
  kind: string;
  /** `body`: change_not_set / show_unsupported / not_found / unavailable. `artifact`: unavailable / unreadable. `history`: no_source. */
  reason?: string | null;
  detail: string;
}

export interface RequestStep {
  key: string;
  position: number;
  status: "done" | "active" | "pending";
}

export interface RequestHistoryEntry {
  source: string;
  atMs: number;
  summary: string;
}

/** `SessionRequestDetail`. A null field could not be read (an empty text / list is a value that was read and is empty). */
export interface SessionRequestDetail {
  id: string;
  title: string | null;
  /** OpenSpec MCP's `list` status word. */
  lane: string | null;
  project: string | null;
  kind: string | null;
  protocol: string | null;
  tags: string[] | null;
  change: string | null;
  /** ms since the epoch (an ISO string is read too). */
  updatedAt: number | string | null;
  body: string | null;
  /** Always empty (the center has no source; the screen says so). Not asked for. */
  steps: RequestStep[];
  /** Always empty (the center has no source; the screen says so). Not asked for. */
  history: RequestHistoryEntry[];
  /** null: the artifacts were not read (the reason is in `missingSources`). */
  artifacts: RequestArtifact[] | null;
  missingSources: RequestMissingSource[];
  deletable: boolean;
}

export interface SessionRequestArtifact {
  name: string;
  capability?: string | null;
  content: string;
}

export interface DeletedSessionRequest {
  id: string;
  title: string;
  change?: string | null;
}
