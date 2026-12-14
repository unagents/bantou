// Single entry point for every call to the center and the OS — components import from
// `~/api` and never call `invoke` or `fetch` directly. The center is reached by GraphQL (`graphql.ts`);
// `invoke` is left for the desktop's own OS-side commands and the calls GraphQL does not have yet (see `center.ts`).
export {
  centerCommonSettingsGet,
  centerUpdateGet,
  centerUpdateCheck,
  centerUpdateStart,
  centerCommonSettingsUpdate,
  openExternalUrl,
  rcList,
  remoteList,
  serverList,
  sessionLogin,
  sessionLoginCode,
  sessionRestart,
  sessionSetModel,
  centerConnection,
  centerIpStatus,
  centerLocalIps,
  centerConnectSnippets,
  centerMcpSnippets,
  centerRegenerateToken,
  centerGetSettings,
  centerSetSettings,
  centerStatus,
} from "./center";
export { GraphqlError } from "./graphql";
// a named agent's login (not used by any screen yet)
export { agentLoginStart, agentLoginAttemptGet, agentLoginSubmitCode, agentLoginCancel, agentLoginCheck } from "./center";
export type { AgentLoginAttempt, AgentLoginAttemptState } from "./center";
export {
  createSession,
  createSessionWithAgentId,
  fetchAgents,
  type CenterAgent,
  sessionPathHints,
  getSessionSettings,
  listSessionChanges,
  listSessions,
  onSessionListChanged,
  onSessionMessage,
  onSessionsChanged,
  OS_NETWORK_EVENT,
  OS_WAKE_EVENT,
  CENTER_RUNNING_EVENT,
  refreshSessions,
  updateSession,
  sleepSession,
  wakeSession,
  updateSessionSettings,
  type SessionMessage,
  type SessionChange,
  type SessionsChange,
  type SleepSessionResult,
} from "./sessions";
export {
  CHECK_FOR_UPDATES_EVENT,
  checkForUpdate,
  downloadAndInstall,
  relaunchApp,
  type DownloadProgress,
  type Update,
} from "./updater";
export {
  onFilesDropped,
  sessionAttachBytes,
  sessionAttachPaths,
  sessionAttachPick,
  sessionAttachFiles,
  pickBrowserFiles,
  attachesFileObjects,
  type AttachOutcome,
} from "./attachment";
export { errorText, logWebview } from "./log";
export { deleteSessionRequest, getSessionRequest, getSessionRequestArtifact } from "./request-detail";
export { CENTER_DETAIL_UNSUPPORTED, RequestDetailError } from "./session-changes-util";
export {
  onSessionOutput,
  onSessionOutputStatus,
  sessionInput,
  sessionOutputStart,
  sessionOutputStop,
  sessionResize,
  type SessionOutput,
  type SessionOutputStatus,
} from "./terminal";
export { pickDirectory } from "./workspace";
