import { getPlatform, getTransport } from "~/tauri";
import { graphql, targetKey } from "./graphql";
import { dropNulls, M_RESTART_SESSION, M_SET_SESSION_MODEL, M_SET_SESSION_MODEL_OLD, M_START_SESSION_LOGIN, M_SUBMIT_SESSION_LOGIN_CODE, M_SUBMIT_SESSION_LOGIN_CODE_KIND, M_UPDATE_CENTER_SETTINGS, M_CHECK_CENTER_UPDATE, M_REPORT_DESKTOP_UPDATED, M_START_CENTER_UPDATE, Q_CENTER_SETTINGS, Q_CENTER_UPDATE, Q_RC_STATUS, Q_REMOTES, Q_REMOTES_SERVERS, Q_SERVER_MAX_PARALLEL, M_SET_SERVER_MAX_PARALLEL, Q_NAMED_AGENTS, M_CREATE_NAMED_AGENT, M_UPDATE_NAMED_AGENT, M_DELETE_NAMED_AGENT, Q_AGENT_DELETE_ESTIMATE, M_DELETE_NAMED_AGENT_HANDOVER, M_CHECK_AGENT_EXECUTABLE, M_SUBMIT_AGENT_CREDENTIAL, S_NAMED_AGENT_CHANGED, S_NAMED_AGENT_CHANGED_112, S_NAMED_AGENT_CHANGED_111, NAMED_AGENT_FIELDS_112, Q_AGENT_MODELS, M_SET_DEFAULT_AGENT, namedAgentDocs, NAMED_AGENT_FIELDS_LEGACY, NAMED_AGENT_FIELDS_111, NAMED_AGENT_FIELDS, Q_AGENT_LOGIN_ATTEMPT, M_START_AGENT_LOGIN, M_SUBMIT_AGENT_LOGIN_CODE, M_CANCEL_AGENT_LOGIN, M_CHECK_AGENT_LOGIN, toRc, toServer } from "./graphql-docs";
import { M_SET_SESSION_MODEL_INTERRUPT } from "./graphql-docs";
import { M_SET_SESSION_AGENT } from "./graphql-docs";
import { compatFor, resetNamedAgentCompat, withCompat, withLoginFields, CREDENTIAL_UNSUPPORTED, type CompatState, type NamedAgentLogin, type NamedAgentLoginFields, type AgentCredentialResult } from "./named-agents-compat";
import { isSchemaRejection } from "./session-changes-util";
import type { CenterUpdate, CenterConnection, CenterConnectSnippets, CenterIpStatus, CenterLoginCode, CenterLoginStart, CenterRcStatus, CenterRemoteRecord, CenterServer, CenterCommonSettings, CenterSettings, CenterStatus } from "../types";

export const centerGetSettings = () => getTransport().invoke<CenterSettings>("center_get_settings");

export const centerSetSettings = async (settings: CenterSettings): Promise<CenterSettings> => {
  const saved = await getTransport().invoke<CenterSettings>("center_set_settings", { settings });
  // the settings may name another center (the desktop's endpoint keeps the same URL): what was learned about the agents' fields is not its
  resetNamedAgentCompat();
  return saved;
};

/** Mint a new token, store it and restart a running center with it. Returns the token. */
export const centerRegenerateToken = () => getTransport().invoke<string>("center_regenerate_token");

/** Addresses of this machine (IPv4 first, then IPv6): the choices for the host of the connection settings. */
export const centerLocalIps = () => getTransport().invoke<string[]>("center_local_ips");

/** The saved IP checked against this machine's addresses now (missing = the saved IP is gone). */
export const centerIpStatus = () => getTransport().invoke<CenterIpStatus>("center_ip_status");

/** Connection snippets (mcp.json / claude mcp add) for the given IP, port and token. The IP is the host they name. */
export const centerConnectSnippets = (bind: string, port: number, token: string) =>
  getTransport().invoke<CenterConnectSnippets>("center_connect_snippets", { bind, port, token });

/**
 * The snippets for a session that uses the center as an MCP tool: they carry a key of the `mcp` kind (it cannot resolve an approval),
 * asked from the center with `token` (`POST /auth/key`; the answer must say `kind: "mcp"`, or the host app refuses it). Keys are not
 * revoked, so call this only when the user asks; the answer's `key` is kept by the caller (`McpSnippetField`: in memory while the
 * app runs) and put into `centerConnectSnippets` to name another IP.
 */
export const centerMcpSnippets = (bind: string, port: number, token: string) =>
  getTransport().invoke<CenterConnectSnippets & { key?: string }>("center_connect_snippets", { bind, port, token, kind: "mcp" });

export const centerStatus = () => getTransport().invoke<CenterStatus>("center_status");

/** `force`: the user asked (a refresh button): a center that refused a key a moment ago is asked again at once. Only the desktop takes it (the web's backend holds the token itself). */
export const centerConnection = (force = false) =>
  getTransport().invoke<CenterConnection>("center_connection", force && getPlatform().centerSidecar !== false ? { force: true } : undefined);

/** The center-wide settings (`centerSettings`: a session's project settings without `servers`). */
export async function centerCommonSettingsGet(): Promise<{ settings: CenterCommonSettings }> {
  const r = await graphql.request<{ centerSettings: CenterCommonSettings }>(Q_CENTER_SETTINGS);
  return { settings: dropNulls(r.centerSettings) };
}

/** Merge `settings` into the center-wide settings (`updateCenterSettings`; `null` removes an item). Returns the whole settings after. */
export async function centerCommonSettingsUpdate(settings: CenterCommonSettings): Promise<{ settings: CenterCommonSettings }> {
  const r = await graphql.request<{ updateCenterSettings: CenterCommonSettings }>(M_UPDATE_CENTER_SETTINGS, { settings });
  return { settings: dropNulls(r.updateCenterSettings) };
}

/**
 * Check a URL before it is handed to the OS: trimmed, no control characters, http(s) only, a host, no userinfo.
 * Returns the normalized string (`URL.href`) to open; throws a readable error otherwise.
 * The host is not restricted to claude's login host (no primary source for the full list; a fixed list could block a valid URL).
 */
export function checkExternalUrl(raw: string): string {
  const s = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error("URL に制御文字・改行が入っている");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error("URL として読めない");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("http(s) の URL のみ開ける");
  if (!u.hostname) throw new Error("URL に host が無い");
  if (u.username || u.password) throw new Error("URL にユーザー情報（user:pass@）が入っている");
  return u.href;
}

/**
 * Open an http(s) URL in this Mac's default browser (tauri-plugin-shell `open`, permission `shell:allow-open`).
 * The re-login URL is opened here, on the desktop's machine — never on the center's host.
 * The URL comes from the center (another host), so it is checked here, right before `invoke`.
 */
export const openExternalUrl = (url: string) => {
  let href: string;
  try {
    href = checkExternalUrl(url);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
  return getPlatform().openExternal(href);
};

/** Start `/login` in the session's claude (`startSessionLogin`): resolves with the URL to open in a browser. */
export const sessionLogin = async (name: string): Promise<CenterLoginStart> =>
  (await graphql.request<{ startSessionLogin: CenterLoginStart }>(M_START_SESSION_LOGIN, { name })).startSessionLogin;

/**
 * Feed the code from the browser to the session's claude (`submitSessionLoginCode`). Resolves with the result also when
 * the login failed (`ok: false`, `error` says why); rejects only when the call itself failed (timeout, no pty).
 */
export async function sessionLoginCode(name: string, code: string): Promise<CenterLoginCode> {
  try {
    return (await graphql.request<{ submitSessionLoginCode: CenterLoginCode }>(M_SUBMIT_SESSION_LOGIN_CODE_KIND, { name, code })).submitSessionLoginCode;
  } catch (e) {
    // An older center rejects the `reason` field (validation error, nothing was run): ask again without it.
    if (!/reason/.test(e instanceof Error ? e.message : String(e))) throw e;
    return (await graphql.request<{ submitSessionLoginCode: CenterLoginCode }>(M_SUBMIT_SESSION_LOGIN_CODE, { name, code })).submitSessionLoginCode;
  }
}

/** Stop the session's claude and start it again with `--continue` (`restartSession`). */
export async function sessionRestart(name: string): Promise<void> {
  await graphql.request(M_RESTART_SESSION, { name });
}

/** W32: save the session's own model (`setSessionModel`; null = the default). `restart`: re-launch a running session now (the conversation continues); otherwise it takes effect at the next launch. */
export interface SessionModelAnswer {
  name: string;
  model: string | null;
  /** W38: re-launched (true) / not (false; see `modelRestartReason`) / null = not asked. Absent = a center older than W38. */
  modelRestarted?: boolean | null;
  /** W38: why it was not re-launched or the re-launch failed (the model is saved anyway; it takes effect at the next launch). */
  modelRestartReason?: string | null;
  /** R20: the model the launch uses now (null = the agent's own default). Absent = an older center. */
  effectiveModel?: string | null;
}
export async function sessionSetModel(name: string, model: string | null, restart: boolean, interrupt = false): Promise<SessionModelAnswer> {
  try {
    // R20: `interrupt` = re-launch even a working session (the user confirmed). `effectiveModel` = what the launch uses now
    return (await graphql.request<{ setSessionModel: SessionModelAnswer }>(M_SET_SESSION_MODEL_INTERRUPT, { name, model, restart, interrupt })).setSessionModel;
  } catch (e) {
    // a center older than R20 rejects `interrupt` / `effectiveModel` (the document did not run): ask again as before
    if (!/"interrupt"|"effectiveModel"/.test(e instanceof Error ? e.message : String(e))) throw e;
  }
  try {
    return (await graphql.request<{ setSessionModel: SessionModelAnswer }>(M_SET_SESSION_MODEL, { name, model, restart })).setSessionModel;
  } catch (e) {
    // a center older than W38 rejects the restart's answer fields (the document did not run): ask again without them
    if (!/"modelRestart(ed|Reason)"/.test(e instanceof Error ? e.message : String(e))) throw e;
    return (await graphql.request<{ setSessionModel: SessionModelAnswer }>(M_SET_SESSION_MODEL_OLD, { name, model, restart })).setSessionModel;
  }
}

/** The peers (servers) registered on the broker (`servers`). */
export async function serverList(): Promise<CenterServer[]> {
  return (await graphql.request<{ servers: Parameters<typeof toServer>[0][] }>(Q_REMOTES_SERVERS)).servers.map(toServer);
}

/** The state of each session's claude process (`rcStatus`). */
export async function rcList(): Promise<CenterRcStatus[]> {
  return (await graphql.request<{ rcStatus: Parameters<typeof toRc>[0][] }>(Q_RC_STATUS)).rcStatus.map(toRc);
}

/** The remote-caps' records (`remotes`): one per session × server. */
export async function remoteList(): Promise<CenterRemoteRecord[]> {
  return (await graphql.request<{ remotes: (Omit<CenterRemoteRecord, "session" | "model" | "finishedAt"> & { session: string | null; model: string | null; finishedAt: string | null })[] }>(Q_REMOTES)).remotes.map(
    (r) => dropNulls(r) as CenterRemoteRecord,
  );
}

/** The center's update state (`centerUpdate`). Throws a validation error from a center without the update feature (see `isCenterUpdateUnsupported`). */
export async function centerUpdateGet(): Promise<CenterUpdate> {
  return (await graphql.request<{ centerUpdate: CenterUpdate }>(Q_CENTER_UPDATE)).centerUpdate;
}

/** Tell the center this app was updated and restarted (`reportDesktopUpdated`). A center without it rejects (the caller ignores it). */
export async function centerReportDesktopUpdated(appVersion: string, previousVersion: string | null): Promise<void> {
  await graphql.request(M_REPORT_DESKTOP_UPDATED, { appVersion, previousVersion });
}

/** Ask the center to look for a newer version (`checkCenterUpdate`). Only when the user pressed the button. */
export async function centerUpdateCheck(): Promise<CenterUpdate> {
  return (await graphql.request<{ checkCenterUpdate: CenterUpdate }>(M_CHECK_CENTER_UPDATE)).checkCenterUpdate;
}

/**
 * Start the replacement (`startCenterUpdate`). `host` and `acknowledgedSessions` are what the user was shown and agreed to:
 * the center refuses when it is another host or when a session is working that was not listed. A refusal rejects with the reason as the message.
 */
export async function centerUpdateStart(version: string, host: string, acknowledgedSessions: string[]): Promise<boolean> {
  return (await graphql.request<{ startCenterUpdate: { accepted: boolean } }>(M_START_CENTER_UPDATE, { version, host, acknowledgedSessions })).startCenterUpdate.accepted;
}

/** A server's max parallel: `setting` null = not set (the server's `default` is in effect). */
export type ServerMaxParallelValue = { setting: number | null; default: number; effective: number };
/**
 * One server of `serverMaxParallel`: `maxParallel` is null when the server is not connected or too old (`supported` false).
 */
export type ServerMaxParallel = { name: string; connected: boolean; supported: boolean; version: string | null; maxParallel: ServerMaxParallelValue | null };
/**
 * The answer of `serverMaxParallel`. `brokerError` = the center could not ask the broker (why); then every row's `connected` is false
 * because it is unknown, not because the server is away. It comes even when `servers` is empty.
 */
export type ServerMaxParallelList = { brokerError: string | null; servers: ServerMaxParallel[] };
export type SetServerMaxParallelResult = { server: string; ok: boolean; error: string | null; maxParallel: ServerMaxParallelValue | null };

/** Each server's max parallel (`serverMaxParallel`). Throws a validation error from a center without it (see `isSchemaRejection`). */
export async function serverMaxParallelList(): Promise<ServerMaxParallelList> {
  return (await graphql.request<{ serverMaxParallel: ServerMaxParallelList }>(Q_SERVER_MAX_PARALLEL)).serverMaxParallel;
}

/**
 * Set a server's max parallel (`setServerMaxParallel`; `null` returns it to the server's default). The server's refusal resolves
 * (`ok: false`, `error` says why); the center's refusal (out of range, not connected, older server, timeout) rejects with the reason as the message.
 */
export async function serverMaxParallelSet(server: string, maxParallel: number | null): Promise<SetServerMaxParallelResult> {
  return (await graphql.request<{ setServerMaxParallel: SetServerMaxParallelResult }>(M_SET_SERVER_MAX_PARALLEL, { server, maxParallel })).setServerMaxParallel;
}

/** The kind's id as the center lists it (`agents`); not a fixed set. */
export type NamedAgentKind = string;
export type { NamedAgentLogin, AgentLoginStatus, AgentLoginHome, AgentLoginMethod, AgentCredentialResult } from "./named-agents-compat";
export type NamedAgent = { id: string; name: string; kind: string; isDefault: boolean; /** 0.1.112: absent from a 0.1.111 center (the icon stays purple). */ color?: string; /** The default model's id (null: not decided). Absent from a center older than the model choice. */ defaultModelId?: string | null; /** false: the id is not in the kind's list now; null: not decided; absent: an older center. */ defaultModelUsable?: boolean | null; /** 0.1.112: the new-session default row (absent from a 0.1.111 center). */ isNewSessionDefault?: boolean; path: string | null; version: string | null; versionReason?: string | null; warning?: string | null; login: NamedAgentLogin; sessions: string[]; sessionCount: number } & NamedAgentLoginFields;
/** A change of one agent (`namedAgentChanged`). `removed`: the agent is gone (`agent` is null). */
export type AgentDeleteMove = { session: string; running: boolean; sleeping: boolean; kindChange: boolean; toAgentId: string | null; toKind: string | null; toModelId: string | null; deferred: boolean };
export type AgentDeleteEstimate = { agentId: string; movingCount: number; deferredCount: number; willBeUnassigned: boolean; newDefaultId: string | null; newDefaultModelId: string | null; moves: AgentDeleteMove[] };
/** What the confirmation showed (sent back so the center can tell the estimate changed). */
export type AgentDeleteExpected = { targetAgentId: string | null; targetModelId: string | null; willBeUnassigned: boolean; movingCount: number; deferredCount: number };
/** `executed: false` = the target / model / unassigned differs from what was shown: nothing was done, `estimate` is the new one. Absent from an older center (= executed). */
export type AgentDeleteResult = { executed?: boolean; removed: boolean; movedCount: number; deferredCount: number; differences: string[]; estimate: AgentDeleteEstimate };
export type NamedAgentChange = { id: string; removed: boolean; agent: NamedAgent | null };
export type AgentExecutableCheck = { ok: boolean; kind: string | null; resolvedPath: string | null; version: string | null; reason: string | null; warning?: string | null };

// A center before 0.1.111 rejects the new fields: ask again with the old ones (remembered per center, see `compatFor`).
const compatNow = async (): Promise<CompatState> => compatFor(await targetKey());
/** The center in use rejected the new fields (the screen hides the paste choice). Known after a read of the list. */
export const namedAgentsLegacy = async (): Promise<boolean> => (await compatNow()).legacy;
/** The center in use is older than 0.1.112 (no colour, no new-session default). Known after a read of the list. */
export const namedAgentsNoColor = async (): Promise<boolean> => { const s = await compatNow(); return s.legacy || s.noColor; };
/** The center in use has the default model fields. Known after a read of the list. */
export const namedAgentsHaveModel = async (): Promise<boolean> => { const s = await compatNow(); return !s.legacy && !s.noColor && !s.noModel; };
const docsFor = (legacy: boolean, noColor = false, noModel = false) => namedAgentDocs(legacy ? NAMED_AGENT_FIELDS_LEGACY : noColor ? NAMED_AGENT_FIELDS_111 : noModel ? NAMED_AGENT_FIELDS_112 : NAMED_AGENT_FIELDS);

/** Named agents (`namedAgents`; no row at all on a fresh environment). Throws a validation error from a center without it (see `isSchemaRejection`). */
export async function namedAgentList(refreshVersions?: boolean): Promise<NamedAgent[]> {
  const st = await compatNow();
  const rows = await withCompat(st, async (legacy) =>
    (await graphql.request<{ namedAgents: NamedAgent[] }>(docsFor(legacy, st.noColor, st.noModel).Q_NAMED_AGENTS, { refreshVersions: refreshVersions ?? null })).namedAgents);
  return rows.map(withLoginFields);
}
/** Create a named agent; the center checks the path (rejects with the reason). */
export async function namedAgentCreate(name: string, kind: NamedAgentKind, path?: string | null, color?: string | null, defaultModelId?: string | null): Promise<NamedAgent> {
  const st = await compatNow();
  return withLoginFields(await withCompat(st, async (legacy) =>
    (await graphql.request<{ createNamedAgent: NamedAgent }>(docsFor(legacy, st.noColor, st.noModel).M_CREATE_NAMED_AGENT, { name, kind, path: path ?? null, ...(!legacy && !st.noColor ? { color: color ?? null } : {}), ...(!legacy && !st.noColor && !st.noModel && defaultModelId ? { defaultModelId } : {}) })).createNamedAgent));
}
/** Rename / change the path (`clearPath` returns to the default lookup). */
export async function namedAgentUpdate(id: string, patch: { name?: string; path?: string; clearPath?: boolean; color?: string; /** Only when the model is touched: absent keeps the saved one. */ defaultModelId?: string }): Promise<NamedAgent> {
  const st = await compatNow();
  return withLoginFields(await withCompat(st, async (legacy) =>
    (await graphql.request<{ updateNamedAgent: NamedAgent }>(docsFor(legacy, st.noColor, st.noModel).M_UPDATE_NAMED_AGENT, { id, name: patch.name ?? null, path: patch.path ?? null, clearPath: patch.clearPath ?? null, ...(!legacy && !st.noColor ? { color: patch.color ?? null } : {}), ...(!legacy && !st.noColor && !st.noModel && patch.defaultModelId ? { defaultModelId: patch.defaultModelId } : {}) })).updateNamedAgent));
}
/** Choose the new-session default (null: none). A center older than 0.1.112 rejects it (see `isSchemaRejection`). */
export async function namedAgentSetDefault(agentId: string | null): Promise<void> {
  await graphql.request(M_SET_DEFAULT_AGENT, { agentId });
}
/** Remove a named agent (the center refuses one in use). */
export async function namedAgentDelete(id: string): Promise<boolean> {
  return (await graphql.request<{ deleteNamedAgent: boolean }>(M_DELETE_NAMED_AGENT, { id })).deleteNamedAgent;
}
/** The delete estimate of an agent; `null` = this center has no estimate (use `namedAgentDelete`). Other failures throw. */
export async function namedAgentDeleteEstimate(id: string): Promise<AgentDeleteEstimate | null> {
  try {
    return (await graphql.request<{ agentDeleteEstimate: AgentDeleteEstimate }>(Q_AGENT_DELETE_ESTIMATE, { id })).agentDeleteEstimate;
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}
/** The points of an estimate that the center compares with its own at removal. */
export const expectedOf = (e: AgentDeleteEstimate): AgentDeleteExpected => ({ targetAgentId: e.newDefaultId, targetModelId: e.newDefaultModelId, willBeUnassigned: e.willBeUnassigned, movingCount: e.movingCount, deferredCount: e.deferredCount });
/** Remove after the estimate was shown (sends what was shown). `executed: false`: nothing was removed, show `estimate` again. */
export async function namedAgentDeleteConfirmed(id: string, shown: AgentDeleteEstimate): Promise<AgentDeleteResult> {
  return (await graphql.request<{ deleteNamedAgentWithHandover: AgentDeleteResult }>(M_DELETE_NAMED_AGENT_HANDOVER, { id, confirmed: true, expected: expectedOf(shown) })).deleteNamedAgentWithHandover;
}
/** Check an executable before saving (version or the reason). */
export async function agentExecutableCheck(kind: string, path: string): Promise<AgentExecutableCheck> {
  return (await graphql.request<{ checkAgentExecutable: AgentExecutableCheck }>(M_CHECK_AGENT_EXECUTABLE, { kind, path })).checkAgentExecutable;
}

// -- a named agent's login (not used by any screen yet) --
export type AgentLoginAttemptState = "STARTING" | "WAITING_CODE" | "WAITING_DEVICE" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "TIMEOUT";
export type AgentLoginAttempt = {
  attemptId: string; agentId: string; kind: string; state: AgentLoginAttemptState;
  loginUrl: string | null; deviceCode: string | null; reason: string | null; startedAt: number; expiresAt: number;
};
/** Start a named agent's login (the center refuses a default agent, the 10 s interval, the concurrency limit). */
export async function agentLoginStart(agentId: string): Promise<AgentLoginAttempt> {
  return (await graphql.request<{ startAgentLogin: AgentLoginAttempt }>(M_START_AGENT_LOGIN, { agentId })).startAgentLogin;
}
/** Poll an attempt; null when it is gone or expired. */
export async function agentLoginAttemptGet(attemptId: string): Promise<AgentLoginAttempt | null> {
  return (await graphql.request<{ agentLoginAttempt: AgentLoginAttempt | null }>(Q_AGENT_LOGIN_ATTEMPT, { attemptId })).agentLoginAttempt;
}
/** Send the code of a claude login. */
export async function agentLoginSubmitCode(attemptId: string, code: string): Promise<AgentLoginAttempt> {
  return (await graphql.request<{ submitAgentLoginCode: AgentLoginAttempt }>(M_SUBMIT_AGENT_LOGIN_CODE, { attemptId, code })).submitAgentLoginCode;
}
/** Cancel an attempt. */
export async function agentLoginCancel(attemptId: string): Promise<AgentLoginAttempt> {
  return (await graphql.request<{ cancelAgentLogin: AgentLoginAttempt }>(M_CANCEL_AGENT_LOGIN, { attemptId })).cancelAgentLogin;
}
/** Check the login again; returns the agent with the new login value. */
export async function agentLoginCheck(agentId: string): Promise<NamedAgent> {
  const st = await compatNow();
  return withLoginFields(await withCompat(st, async (legacy) =>
    (await graphql.request<{ checkAgentLogin: NamedAgent }>(docsFor(legacy, st.noColor, st.noModel).M_CHECK_AGENT_LOGIN, { agentId })).checkAgentLogin));
}

/**
 * Paste a credential (a token / API key). The value goes only in the request variables: it is not logged, not kept, not put in an error.
 * A center without it answers `CREDENTIAL_UNSUPPORTED` (the screen hides the paste choice).
 */
export async function agentCredentialSubmit(agentId: string, credential: string): Promise<AgentCredentialResult> {
  try {
    const r = (await graphql.request<{ submitAgentCredential: AgentCredentialResult }>(M_SUBMIT_AGENT_CREDENTIAL, { agentId, credential })).submitAgentCredential;
    return { ok: r.ok === true, reason: r.reason ?? null };
  } catch (e) {
    if (isSchemaRejection(e)) return CREDENTIAL_UNSUPPORTED;
    // do not pass the original error on: build the text again (the value must not travel in it)
    return { ok: false, reason: e instanceof Error && e.message && !e.message.includes(credential) ? e.message : "送れなかった" };
  }
}

/** `open`: the stream is (re)opened (nothing is replayed: read the list again). `rejected`: the center has no such subscription, or refused it. */
export type AgentStreamState = "open" | "retrying" | "rejected";
type AgentChangeListener = (c: NamedAgentChange) => void;
type AgentStateListener = (state: AgentStreamState) => void;
const agentListeners = new Set<AgentChangeListener>();
const agentStateListeners = new Set<AgentStateListener>();
let agentStream: (() => void) | undefined;
let agentStreamState: AgentStreamState = "retrying";

function openAgentStream(level: 0 | 1 | 2 = 0): () => void {
  const tell = (s: AgentStreamState) => {
    agentStreamState = s;
    [...agentStateListeners].forEach((l) => l(s));
  };
  agentStreamState = "retrying";
  let stop: () => void = () => undefined;
  let fell = false;
  // A 0.1.111 center rejects `color` in the document: ask again with the document it knows (once), before telling "rejected".
  const fallback = (state: string, message: unknown): boolean => {
    if (level === 2 || fell || !(state === "rejected" || isSchemaRejection(message))) return false;
    fell = true;
    queueMicrotask(() => { stop(); stop = openAgentStream((level + 1) as 1 | 2); });
    return true;
  };
  stop = graphql.subscribe<{ namedAgentChanged: NamedAgentChange }>(level === 2 ? S_NAMED_AGENT_CHANGED_111 : level === 1 ? S_NAMED_AGENT_CHANGED_112 : S_NAMED_AGENT_CHANGED, () => ({}), {
    onNext: (d) => {
      const c = d.namedAgentChanged;
      const change = { ...c, agent: c.agent ? withLoginFields(c.agent) : null };
      [...agentListeners].forEach((l) => l(change));
    },
    onOpen: () => tell("open"),
    // a refused document (an older center) comes as "retrying" with the validation error when its HTTP status is not 2xx
    onStatus: (state, message) => {
      if (fallback(state, message)) return;
      tell(state === "rejected" || isSchemaRejection(message) ? "rejected" : "retrying");
    },
  });
  return () => stop();
}

/**
 * Watch the agents' changes (`namedAgentChanged`). One stream for every listener (a browser on http/1.1 has 6 connections per host).
 * Returns the function that stops it; the last listener closes the stream.
 */
export function onNamedAgentChanged(handler: AgentChangeListener, onState?: AgentStateListener): () => void {
  agentListeners.add(handler);
  if (onState) agentStateListeners.add(onState);
  // told after the caller has its stop function
  if (agentStream) queueMicrotask(() => onState && agentStateListeners.has(onState) && onState(agentStreamState));
  else agentStream = openAgentStream();
  return () => {
    agentListeners.delete(handler);
    if (onState) agentStateListeners.delete(onState);
    if (agentListeners.size === 0) {
      agentStream?.();
      agentStream = undefined;
    }
  };
}

/**
 * Whether this screen may keep one more live stream. The desktop's requests go through the app (no limit). A browser allows 6
 * connections per host on http/1.1, and the PC screen of the web already keeps 5 (the lists, the messages, the approvals, the events
 * and the conversation): a 6th stops every request. Only http/2 and later may; otherwise the list is read at an interval.
 */
export function canStreamAgents(): boolean {
  if ((getTransport() as { graphqlHost?: unknown }).graphqlHost) return true;
  if (typeof performance === "undefined") return false;
  const nav = performance.getEntriesByType?.("navigation")[0] as { nextHopProtocol?: string } | undefined;
  return /^h[23]/.test(nav?.nextHopProtocol ?? "");
}

/** The answer of setSessionAgent (the session after the switch). */
export interface SessionAgentSwitch {
  name: string;
  agent: string;
  agentId: string;
  agentName: string;
  model: string | null;
  state: string;
  sleeping: boolean;
}
/**
 * Switch a session's agent. `acknowledgeNewConversation` only when the user confirmed a kind change (the conversation starts anew).
 * Throws the center's reason when refused; a validation error from a center without it (see `isSchemaRejection`).
 */
export async function sessionAgentSet(name: string, agentId: string, acknowledgeNewConversation = false): Promise<SessionAgentSwitch> {
  return (await graphql.request<{ setSessionAgent: SessionAgentSwitch }>(M_SET_SESSION_AGENT, { name, agentId, acknowledgeNewConversation: acknowledgeNewConversation ? true : null })).setSessionAgent;
}

/** A kind's model list for the default-model choice. */
export type KindModels = { id: string; label: string; models: { id: string; label: string }[]; recommendedModelId: string | null; catalogAvailable: boolean; catalogReason: string | null };
/** The kinds' model lists. null = the center does not have them (an older center): the screen says to update it. */
export async function fetchKindModels(): Promise<KindModels[] | null> {
  try {
    return (await graphql.request<{ agents: KindModels[] }>(Q_AGENT_MODELS)).agents;
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}
/** The Japanese short text for a failed save (`extensions.agentCode`), or the center's own message. */
export function agentErrorText(e: unknown): string {
  const code = (e as { agentCode?: string; extensions?: { agentCode?: string } } | null);
  const c = code?.agentCode ?? code?.extensions?.agentCode;
  const t = c ? AGENT_CODE_TEXT[c] : undefined;
  return t ?? (e instanceof Error ? e.message : String(e)).replace(/^.*?OPERATION_FAILED:?\s*/, "");
}
const AGENT_CODE_TEXT: Record<string, string> = {
  model_required: "モデルを選んでください",
  unknown_model: "そのモデルは選べません。選び直してください",
  wrong_plugin: "このエージェントでは使えないモデルです。選び直してください",
  catalog_unavailable: "モデルの一覧を用意できないので、保存できません",
  default_required: "既定のエージェントは外せません。ほかを既定にしてから外してください",
};
