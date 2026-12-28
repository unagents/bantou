// The GraphQL documents of the screens and the small conversions between the schema's answers and the screens' types
// (`packages/ui/types`). Pure (no Tauri / Nuxt import), so it is tested on its own. Document names follow
// docs/design/center-graphql-server.md 3.1 / 3.2; fields follow packages/center/src/graphql/schema-*.ts.

import { ALL_SESSION_FIELDS, type SessionFieldSet } from "./session-fields-util";
import type { CenterRcStatus, CenterServer, ProjectSettings, Session, SessionCapabilities, SessionRemote } from "../types";

// -- fields ---------------------------------------------------------------------------------------------

const ISSUE = "server remoteId lastOkAt at kind taskId detail";

const CAPABILITIES_FIELDS = "label remoteUrl backgroundCount outputStyle instructions";
/** Capabilities a center may not know yet (the `agentExtras` group of the Session fields). */
const CAPABILITIES_EXTRA_FIELDS = "tempChat modelExample";

/** The Session fields to ask for; a group a center does not know is left out (see `session-fields-util.ts`). */
export const sessionFields = (f: SessionFieldSet = ALL_SESSION_FIELDS) => `name state sessionUrl source lastError path
  contextUsage { usedTokens windowTokens percent updatedAt }
  instructions activity activityAt background { subagents tasks }
  remote { running waitingReply unreachable { ${ISSUE} } lost { ${ISSUE} } stopped { ${ISSUE} } }
  auth loginUrl loginError sleeping${f.inputLocked ? " inputLocked" : ""}${f.agent ? ` agent backgroundKnown capabilities { ${CAPABILITIES_FIELDS}${f.agentExtras ? ` ${CAPABILITIES_EXTRA_FIELDS}` : ""} }` : ""}${f.model ? " model" : ""}${f.effectiveModel ? " effectiveModel" : ""}${f.agentId ? " agentId agentName" : ""}${f.view ? " view" : ""}${f.modelView ? " modelId modelLabel modelListed modelSource" : ""}`;

export const SESSION_FIELDS = sessionFields();
const SETTINGS_FIELDS = "instructions addDirs outputStyle servers mcpServers memory projectMemory mcp mcpConnections mcpSecrets coordinator";

// -- query / mutation documents ---------------------------------------------------------------------------

export const qSessions = (f?: SessionFieldSet) => `query Sessions { sessions { reachable reason sessions { ${sessionFields(f)} } } }`;
/** The agents the center can use (its own request: apart from the session list, so an older center's rejection of it touches nothing else). */
export const Q_AGENTS = `query Agents { agents { id label available reason capabilities { ${CAPABILITIES_FIELDS} } } }`;
/** The per-agent setting items (`agents.options`). A request of its own: a center without it rejects only this one (see `api/agent-options.ts`). */
export const Q_AGENT_OPTIONS = "query AgentOptions { agents { id options { key label kind choices { value label } help applies } } }";
/** Whether bantou handles the login of each kind (`agents.login`). A request of its own: a center without it rejects only this one. */
/** The kinds' model lists (the default-model choice). A center without `models` rejects it: the screen shows 「center を更新すると選べます」. */
export const Q_AGENT_MODELS = "query AgentModels { agents { id label models { id label } recommendedModelId catalogAvailable catalogReason } }";
export const Q_AGENT_LOGIN_KINDS = "query AgentLoginKinds { agents { id login } }";
/** The session's saved values of those items (`Session.agentOptions`). A request of its own for the same reason. */
export const Q_SESSION_AGENT_OPTIONS = "query SessionAgentOptions($name: String!) { session(name: $name) { name agentOptions { key value } } }";
export const M_SET_SESSION_AGENT_OPTION = "mutation SetSessionAgentOption($name: String!, $key: String!, $value: String) { setSessionAgentOption(name: $name, key: $key, value: $value) { name agentOptions { key value } } }";
/** The session's extra instructions per agent (`agentInstructions`: agent id → text). Requests of their own: a center without the item rejects only these (see `api/agent-instructions.ts`). */
export const Q_SESSION_AGENT_INSTRUCTIONS = "query SessionAgentInstructions($name: String!) { sessionSettings(name: $name) { agentInstructions } }";
export const M_SET_SESSION_AGENT_INSTRUCTIONS = "mutation SetSessionAgentInstructions($name: String!, $settings: ProjectSettingsInput!) { updateSessionSettings(name: $name, settings: $settings) { agentInstructions } }";
export const Q_SESSION_CHANGES = "query SessionChanges($session: String!) { sessionChanges(session: $session) { name title status } }";
/** Same without `status`: for a center older than the one that returns each change's status (its schema rejects the field). */
export const Q_SESSION_CHANGES_NO_STATUS = "query SessionChanges($session: String!) { sessionChanges(session: $session) { name title } }";
/** Same without `title`: for a center older than the one that returns the title (its schema rejects the field, which fails the whole query). */
export const Q_SESSION_CHANGES_NAMES = "query SessionChanges($session: String!) { sessionChanges(session: $session) { name } }";
export const Q_SESSION_SETTINGS = `query SessionSettings($name: String!) { sessionSettings(name: $name) { ${SETTINGS_FIELDS} } }`;
const CENTER_SETTINGS_FIELDS = "instructions addDirs outputStyle guardrailSchemas openspecUrl workerArgs mcpServers memory projectMemory mcp mcpConnections mcpSecrets coordinator";

export const Q_CENTER_INFO = "query CenterInfo { centerInfo { workspace } }";
export const Q_CENTER_SETTINGS = `query CenterSettings { centerSettings { ${CENTER_SETTINGS_FIELDS} } }`;
export const M_UPDATE_CENTER_SETTINGS = `mutation UpdateCenterSettings($settings: CenterSettingsInput!) { updateCenterSettings(settings: $settings) { ${CENTER_SETTINGS_FIELDS} } }`;
export const Q_REMOTES = "query Remotes { remotes { remote_id session server state model createdAt finishedAt } }";
export const Q_REMOTES_SERVERS = "query Servers { servers { name host protocol lastSeen } }";
export const Q_RC_STATUS = "query RcStatus { rcStatus { project path state pid sessionUrl restarts lastError } }";

/**
 * `withAgent`: the request names an agent (`agent: String`); a center older than the agents does not know the argument, so it is left out for claude.
 * `withRepo`: the request names the repository choice (`repository`; only for a center with the repository connections, and only for 既存 / 新規: nothing said = a local git).
 */
export const mCreateSession = (f?: SessionFieldSet, withAgent = false, withRepo = false) =>
  `mutation CreateSession($name: String!, $path: String, $settings: ProjectSettingsInput${withAgent ? ", $agent: String" : ""}${withRepo ? ", $repository: RepositoryChoiceInput" : ""}) { createSession(name: $name, path: $path, settings: $settings${withAgent ? ", agent: $agent" : ""}${withRepo ? ", repository: $repository" : ""}) { ${sessionFields(f)} } }`;
/** createSession with a named agent (`agentId`; a center with `namedAgents` only). */
export const mCreateSessionWithAgentId = (f?: SessionFieldSet, withModel = false, withRepo = false) =>
  `mutation CreateSession($name: String!, $path: String, $settings: ProjectSettingsInput, $agentId: String${withModel ? ", $model: String" : ""}${withRepo ? ", $repository: RepositoryChoiceInput" : ""}) { createSession(name: $name, path: $path, settings: $settings, agentId: $agentId${withModel ? ", model: $model" : ""}${withRepo ? ", repository: $repository" : ""}) { ${sessionFields(f)} } }`;
export const mUpdateSession = (f?: SessionFieldSet) => `mutation UpdateSession($name: String!, $newName: String, $path: String, $move: Boolean) { updateSession(name: $name, newName: $newName, path: $path, move: $move) { ${sessionFields(f)} } }`;
/** Only used with the user's acknowledgement: a center before this argument rejects the document, so the plain one above stays for the normal sleep. */
export const M_SLEEP_SESSION_ACK = "mutation SleepSessionAck($name: String!, $ack: Boolean) { sleepSession(name: $name, acknowledgeUnknownBackground: $ack) { name state accepted sleeping pending } }";
export const M_SLEEP_SESSION = "mutation SleepSession($name: String!) { sleepSession(name: $name) { name state accepted sleeping pending } }";
export const M_STOP_SESSION = "mutation StopSession($name: String!) { stopSession(name: $name) }";
export const mWakeSession = (f?: SessionFieldSet) => `mutation WakeSession($name: String!) { wakeSession(name: $name) { ${sessionFields(f)} } }`;
export const M_UPDATE_SESSION_SETTINGS = `mutation UpdateSessionSettings($name: String!, $settings: ProjectSettingsInput!) { updateSessionSettings(name: $name, settings: $settings) { ${SETTINGS_FIELDS} } }`;
export const M_START_SESSION_LOGIN = "mutation StartSessionLogin($name: String!) { startSessionLogin(name: $name) { name loginUrl } }";
export const M_SUBMIT_SESSION_LOGIN_CODE = "mutation SubmitSessionLoginCode($name: String!, $code: String!) { submitSessionLoginCode(name: $name, code: $code) { name ok auth error } }";
/** Same with the failure kind. An older center rejects the field: `sessionLoginCode` then falls back to the document above. */
export const M_SUBMIT_SESSION_LOGIN_CODE_KIND = "mutation SubmitSessionLoginCode($name: String!, $code: String!) { submitSessionLoginCode(name: $name, code: $code) { name ok auth error reason } }";
export const M_RESTART_SESSION = "mutation RestartSession($name: String!) { restartSession(name: $name) }";
/** W32: save the session's own model (null = the default); `restart` re-launches a running session with it (the conversation continues). */
export const M_SET_SESSION_MODEL = "mutation SetSessionModel($name: String!, $model: String, $restart: Boolean) { setSessionModel(name: $name, model: $model, restart: $restart) { name model modelRestarted modelRestartReason } }";
/** Same without the restart's answer: for a center older than W38 (its schema rejects `modelRestarted`). */
export const M_SET_SESSION_MODEL_OLD = "mutation SetSessionModel($name: String!, $model: String, $restart: Boolean) { setSessionModel(name: $name, model: $model, restart: $restart) { name model } }";
/** R20: `interrupt` (re-launch a working session only when the user confirmed) and the launch's `effectiveModel` in the answer. */
export const M_SET_SESSION_MODEL_INTERRUPT = "mutation SetSessionModel($name: String!, $model: String, $restart: Boolean, $interrupt: Boolean) { setSessionModel(name: $name, model: $model, restart: $restart, interrupt: $interrupt) { name model effectiveModel modelRestarted modelRestartReason } }";
export const M_ATTACH_TO_SESSION = "mutation AttachToSession($session: String!, $type: String!, $dataB64: String!) { attachToSession(session: $session, type: $type, dataB64: $dataB64) { path bytes } }";

// -- subscription documents ---------------------------------------------------------------------------------

export const S_SESSIONS_CHANGED = "subscription SessionsChanged { sessionsChanged { reason name detail cause } }";
/** For a center whose schema has `detail` but no `cause` (before the model rule). */
export const S_SESSIONS_CHANGED_NO_CAUSE = "subscription SessionsChanged { sessionsChanged { reason name detail } }";
/** For a center whose schema has no `detail` yet (an older host): the same stream without it. */
export const S_SESSIONS_CHANGED_NO_DETAIL = "subscription SessionsChanged { sessionsChanged { reason name } }";
export const S_SESSION_MESSAGE = "subscription SessionMessage { sessionMessage { session text at } }";

// -- answers -> screen types ------------------------------------------------------------------------------

/** The schema answers `null` for what is not set; the screens' settings types leave it out (in an update `null` means remove). */
export function dropNulls<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null)) as T;
}

export interface GqlSession extends Omit<Session, "activity" | "remote"> {
  activity: "working" | "needs_input" | "idle" | "unknown" | null;
  remote: {
    running: number;
    waitingReply: number;
    unreachable: Record<string, unknown>[] | null;
    lost: Record<string, unknown>[] | null;
    stopped: Record<string, unknown>[] | null;
  } | null;
}

/** The screens write `needs-input`; a GraphQL enum value cannot hold a `-` (center `resolvers/enums.ts`). */
export function toSession(g: GqlSession): Session {
  const r = g.remote;
  const remote: SessionRemote | null = r
    ? {
        running: r.running,
        waitingReply: r.waitingReply,
        // absent (not null) when there is none: the screens test `?.length`
        ...(r.unreachable ? { unreachable: r.unreachable.map(issue) } : {}),
        ...(r.lost ? { lost: r.lost.map(issue) } : {}),
        ...(r.stopped ? { stopped: r.stopped.map(issue) } : {}),
      }
    : null;
  // absent means false (a center older than `inputLocked`: the document was asked again without it)
  // `agent` and `capabilities` are kept as the center sent them: both absent = a center older than the agent adapters;
  // `agent` returned with `capabilities` null = an agent this center cannot run
  const a = g as { agent?: string; capabilities?: SessionCapabilities | null };
  return { ...g, activity: g.activity === "needs_input" ? "needs-input" : g.activity, remote, inputLocked: (g as { inputLocked?: boolean }).inputLocked === true, backgroundKnown: (g as { backgroundKnown?: boolean }).backgroundKnown !== false, agent: a.agent, capabilities: a.capabilities ?? null } as Session;
}

// `lastOkAt` is allowed to be null in the screens' type (none answered yet); the others are absent when not sent
function issue(i: Record<string, unknown>): never {
  const { lastOkAt, ...rest } = i;
  return { ...dropNulls(rest), ...(lastOkAt === undefined ? {} : { lastOkAt }) } as never;
}

export const toSettings = (g: ProjectSettings): ProjectSettings => dropNulls(g);

export function toServer(g: { name: string; host: string | null; protocol: string | null; lastSeen: string | null }): CenterServer {
  return { name: g.name, host: g.host, protocol: g.protocol, last_seen: g.lastSeen };
}

/** `lastError` is optional in the screens' type (`pid` / `sessionUrl` are already nullable there). */
export function toRc(g: Omit<CenterRcStatus, "lastError"> & { lastError: string | null }): CenterRcStatus {
  const { lastError, ...rest } = g;
  return lastError === null ? rest : { ...rest, lastError };
}

// -- center update (kept apart from every list query: an older center rejects these documents, and that must not touch the others) --
const CENTER_UPDATE_FIELDS = "currentVersion appVersion latestVersion checkedAt state step message canUpdate canUpdateReason host workingSessions { name state } available resultAt";
export const Q_CENTER_UPDATE = `query CenterUpdate { centerUpdate { ${CENTER_UPDATE_FIELDS} } }`;
export const M_REPORT_DESKTOP_UPDATED = `mutation ReportDesktopUpdated($appVersion: String!, $previousVersion: String) { reportDesktopUpdated(appVersion: $appVersion, previousVersion: $previousVersion) }`;
export const M_CHECK_CENTER_UPDATE = `mutation CheckCenterUpdate { checkCenterUpdate { ${CENTER_UPDATE_FIELDS} } }`;
export const M_START_CENTER_UPDATE = "mutation StartCenterUpdate($version: String!, $host: String!, $acknowledgedSessions: [String!]!) { startCenterUpdate(version: $version, host: $host, acknowledgedSessions: $acknowledgedSessions) { accepted } }";

// -- each server's max parallel (kept apart: an older center rejects these documents, and that must not touch the others) --
const MAX_PARALLEL_FIELDS = "maxParallel { setting default effective }";
export const Q_SERVER_MAX_PARALLEL = `query ServerMaxParallel { serverMaxParallel { brokerError servers { name connected supported version ${MAX_PARALLEL_FIELDS} } } }`;
export const M_SET_SERVER_MAX_PARALLEL = `mutation SetServerMaxParallel($server: String!, $maxParallel: Int) { setServerMaxParallel(server: $server, maxParallel: $maxParallel) { server ok error ${MAX_PARALLEL_FIELDS} } }`;

/** Named agents (docs/design/named-agents.md 5.1). Not used by any screen yet. */
/** The fields an older center (before 0.1.111) knows. `isDefault` / `login` stay for it. */
export const NAMED_AGENT_FIELDS_LEGACY = "id name kind isDefault path version versionReason warning login sessions sessionCount";
/** + the equal-footing fields (named-agents.md A.5). An older center rejects them: the screen asks again with `NAMED_AGENT_FIELDS_LEGACY` (A.12). */
export const NAMED_AGENT_FIELDS_111 = `${NAMED_AGENT_FIELDS_LEGACY} loginStatus loginReason loginExpiresAt loginHome loginMethod checkedAt`;
/** + the colour and the new-session default (0.1.112). A 0.1.111 center rejects them: the screen asks again with `NAMED_AGENT_FIELDS_111` (the icon stays purple, no default choice). */
export const NAMED_AGENT_FIELDS_112 = `${NAMED_AGENT_FIELDS_111} color isNewSessionDefault`;
/** + the default model (`defaultModelId` / `defaultModelUsable`). A 0.1.112 center rejects them: the screen asks again with `NAMED_AGENT_FIELDS_112` (no model choice). */
export const NAMED_AGENT_FIELDS = `${NAMED_AGENT_FIELDS_112} defaultModelId defaultModelUsable`;
/** The documents that return a NamedAgent, for the given field list; `color`: the create / update documents take a `color` argument (0.1.112). */
export const namedAgentDocs = (fields: string, color = fields === NAMED_AGENT_FIELDS || fields === NAMED_AGENT_FIELDS_112, model = fields === NAMED_AGENT_FIELDS) => ({
  Q_NAMED_AGENTS: `query NamedAgents($refreshVersions: Boolean) { namedAgents(refreshVersions: $refreshVersions) { ${fields} } }`,
  M_CREATE_NAMED_AGENT: color
    ? `mutation CreateNamedAgent($name: String!, $kind: String!, $path: String, $color: String${model ? ", $defaultModelId: String" : ""}) { createNamedAgent(name: $name, kind: $kind, path: $path, color: $color${model ? ", defaultModelId: $defaultModelId" : ""}) { ${fields} } }`
    : `mutation CreateNamedAgent($name: String!, $kind: String!, $path: String) { createNamedAgent(name: $name, kind: $kind, path: $path) { ${fields} } }`,
  M_UPDATE_NAMED_AGENT: color
    ? `mutation UpdateNamedAgent($id: String!, $name: String, $path: String, $clearPath: Boolean, $color: String${model ? ", $defaultModelId: String" : ""}) { updateNamedAgent(id: $id, name: $name, path: $path, clearPath: $clearPath, color: $color${model ? ", defaultModelId: $defaultModelId" : ""}) { ${fields} } }`
    : `mutation UpdateNamedAgent($id: String!, $name: String, $path: String, $clearPath: Boolean) { updateNamedAgent(id: $id, name: $name, path: $path, clearPath: $clearPath) { ${fields} } }`,
  M_CHECK_AGENT_LOGIN: `mutation CheckAgentLogin($agentId: String!) { checkAgentLogin(agentId: $agentId) { ${fields} } }`,
});
export const Q_NAMED_AGENTS = namedAgentDocs(NAMED_AGENT_FIELDS).Q_NAMED_AGENTS;
export const M_CREATE_NAMED_AGENT = namedAgentDocs(NAMED_AGENT_FIELDS).M_CREATE_NAMED_AGENT;
export const M_UPDATE_NAMED_AGENT = namedAgentDocs(NAMED_AGENT_FIELDS).M_UPDATE_NAMED_AGENT;
/** The new-session default (0.1.112; `agentId: null` = none). Returns the rows that changed. A 0.1.111 center rejects it (the screen does not offer it). */
export const M_SET_DEFAULT_AGENT = `mutation SetDefaultAgent($agentId: String) { setDefaultAgent(agentId: $agentId) { id } }`;
/** Pasting a credential. The value goes only in the variables; it is never logged. A center before 0.1.111 rejects it. */
export const M_SUBMIT_AGENT_CREDENTIAL = "mutation SubmitAgentCredential($agentId: String!, $credential: String!) { submitAgentCredential(agentId: $agentId, credential: $credential) { ok reason agent { id loginStatus loginReason } } }";
/** One agent's change (named-agents.md A.5). An older center rejects it: the screen polls `namedAgents` every 3 s. */
export const S_NAMED_AGENT_CHANGED = `subscription NamedAgentChanged { namedAgentChanged { id removed agent { ${NAMED_AGENT_FIELDS} } } }`;
/** The same for a 0.1.111 center (no colour, no new-session default). */
export const S_NAMED_AGENT_CHANGED_112 = `subscription NamedAgentChanged { namedAgentChanged { id removed agent { ${NAMED_AGENT_FIELDS_112} } } }`;
export const S_NAMED_AGENT_CHANGED_111 = `subscription NamedAgentChanged { namedAgentChanged { id removed agent { ${NAMED_AGENT_FIELDS_111} } } }`;
export const M_DELETE_NAMED_AGENT = `mutation DeleteNamedAgent($id: String!) { deleteNamedAgent(id: $id) }`;
/** Delete estimate (centers with agentDeleteEstimate; an older one rejects the schema). */
export const Q_AGENT_DELETE_ESTIMATE = `query AgentDeleteEstimate($id: String!) { agentDeleteEstimate(id: $id) { agentId movingCount deferredCount willBeUnassigned newDefaultId newDefaultModelId moves { session running sleeping kindChange toAgentId toKind toModelId deferred } } }`;
export const M_DELETE_NAMED_AGENT_HANDOVER = `mutation DeleteNamedAgentWithHandover($id: String!, $confirmed: Boolean!, $expected: AgentDeleteExpectedInput) { deleteNamedAgentWithHandover(id: $id, confirmed: $confirmed, expected: $expected) { executed removed movedCount deferredCount differences estimate { agentId movingCount deferredCount willBeUnassigned newDefaultId newDefaultModelId moves { session running sleeping kindChange toAgentId toKind toModelId deferred } } } }`;
/** Switch a session's agent (setSessionAgent). Refused with the reason (busy, kind change without acknowledgement, ...). */
export const M_SET_SESSION_AGENT = `mutation SetSessionAgent($name: String!, $agentId: String!, $acknowledgeNewConversation: Boolean) { setSessionAgent(name: $name, agentId: $agentId, acknowledgeNewConversation: $acknowledgeNewConversation) { name agent agentId agentName model state sleeping } }`;
export const M_CHECK_AGENT_EXECUTABLE = `mutation CheckAgentExecutable($kind: String!, $path: String!) { checkAgentExecutable(kind: $kind, path: $path) { ok kind resolvedPath version reason warning } }`;
/** A named agent's login (docs/design/named-agents.md, credential). Kept apart: an older center rejects these documents. Not used by any screen yet. */
const AGENT_LOGIN_ATTEMPT_FIELDS = "attemptId agentId kind state loginUrl deviceCode reason startedAt expiresAt";
export const Q_AGENT_LOGIN_ATTEMPT = `query AgentLoginAttempt($attemptId: String!) { agentLoginAttempt(attemptId: $attemptId) { ${AGENT_LOGIN_ATTEMPT_FIELDS} } }`;
export const M_START_AGENT_LOGIN = `mutation StartAgentLogin($agentId: String!) { startAgentLogin(agentId: $agentId) { ${AGENT_LOGIN_ATTEMPT_FIELDS} } }`;
export const M_SUBMIT_AGENT_LOGIN_CODE = `mutation SubmitAgentLoginCode($attemptId: String!, $code: String!) { submitAgentLoginCode(attemptId: $attemptId, code: $code) { ${AGENT_LOGIN_ATTEMPT_FIELDS} } }`;
export const M_CANCEL_AGENT_LOGIN = `mutation CancelAgentLogin($attemptId: String!) { cancelAgentLogin(attemptId: $attemptId) { ${AGENT_LOGIN_ATTEMPT_FIELDS} } }`;
export const M_CHECK_AGENT_LOGIN = namedAgentDocs(NAMED_AGENT_FIELDS).M_CHECK_AGENT_LOGIN;
// -- request detail (kept apart from every list query: an older center rejects these documents, and that must not touch the others) --
/** Same as `Q_SESSION_CHANGES` with `requirementId` (the id of each row's request): a center older than it rejects the field, and `fetchSessionChanges` asks again with `Q_SESSION_CHANGES`. */
export const Q_SESSION_CHANGES_WITH_ID = "query SessionChanges($session: String!) { sessionChanges(session: $session) { name title status requirementId } }";
// `steps` and `history` of `SessionRequestDetail` are always empty on the center (design Decision 14), so they are not asked for.
const REQUEST_ARTIFACT_FIELDS = "name capability status present approval { approved approvedAt }";
const REQUEST_MISSING_FIELDS = "item artifact service kind reason detail";
const REQUEST_DETAIL_FIELDS = `id title lane project kind protocol tags change updatedAt body artifacts { ${REQUEST_ARTIFACT_FIELDS} } missingSources { ${REQUEST_MISSING_FIELDS} } deletable`;
export const Q_SESSION_REQUEST = `query SessionRequest($session: String!, $id: String!) { sessionRequest(session: $session, id: $id) { ${REQUEST_DETAIL_FIELDS} } }`;
export const Q_SESSION_REQUEST_ARTIFACT = "query SessionRequestArtifact($session: String!, $id: String!, $name: String!, $capability: String) { sessionRequestArtifact(session: $session, id: $id, name: $name, capability: $capability) { name capability content } }";
export const M_DELETE_SESSION_REQUEST = "mutation DeleteSessionRequest($session: String!, $id: String!) { deleteSessionRequest(session: $session, id: $id) { id title change } }";
