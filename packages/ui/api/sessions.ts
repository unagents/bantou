import { fetchSessionChanges, type ChangeStatus } from "./session-changes-util";
import { getPlatform } from "~/tauri";
import { isSchemaRejection } from "./session-changes-util";
import { stopSessionWith } from "./stop-session";
import type { ProjectSettings, Session, SessionCapabilities, SessionList, SessionPathHints } from "../types";
import { centerConnection } from "./center";
import { DEFAULT_AGENT } from "../composables/agentView";
import { graphql, targetKey } from "./graphql";
import { resetNamedAgentCompat } from "./named-agents-compat";
import { repoSupport, type RepositoryChoice } from "./repo-util";
import { createSessionFieldsFallback } from "./session-fields-util";
import { subscribeSessionsChanged } from "./sessions-stream";
import {
  M_SLEEP_SESSION,
  M_SLEEP_SESSION_ACK,
  M_UPDATE_SESSION_SETTINGS,
  mCreateSession,
  mCreateSessionWithAgentId,
  mUpdateSession,
  mWakeSession,
  Q_AGENTS,
  Q_CENTER_INFO,
  Q_SESSION_SETTINGS,
  qSessions,
  S_SESSION_MESSAGE,
  toSession,
  toSettings,
  type GqlSession,
} from "./graphql-docs";

/** The machine woke from sleep (emitted by the Rust side). */
export const OS_WAKE_EVENT = "bantou://os-wake";
/** The own sidecar center was started (it may not be listening yet; emitted by the Rust side). */
export const CENTER_RUNNING_EVENT = "bantou://center-running";
/** A network interface or address changed (emitted by the Rust side). */
export const OS_NETWORK_EVENT = "bantou://os-network-changed";

/** Every document that returns a session asks for the optional fields (`inputLocked`, `agent` + `capabilities`); a center that does not know a field is asked again without it (and remembered, until the stream reopens). */
const askSession = createSessionFieldsFallback(targetKey);

// -- the session list: the last answer is kept here (the screens read it without asking the center) -----------------

type Listener<T> = (payload: T) => void;

/** A tiny local event source (the list and the stream events are client-side now; nothing comes through `listen`). */
function emitter<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    on(l: Listener<T>): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit(p: T) {
      for (const l of [...listeners]) l(p);
    },
    get size() {
      return listeners.size;
    },
  };
}

let lastList: SessionList = { sessions: [], reachable: true, reason: null, rev: -1 };
let rev = 0;
const listChanged = emitter<SessionList>();

function keep(next: Omit<SessionList, "rev">): SessionList {
  lastList = { ...next, rev: rev++ };
  listChanged.emit(lastList);
  return lastList;
}

/** The center's list as last fetched, without asking the center. */
export const listSessions = (): Promise<SessionList> => Promise.resolve(lastList);

/** The list was read again (`refreshSessions`): the board reads `listSessions()` then. */
export const onSessionListChanged = (handler: () => void): (() => void) => listChanged.on(() => handler());

/** Ask the center for `sessions` again. When it cannot be asked, the last list comes back with `reachable: false`. */
export async function refreshSessions(): Promise<SessionList> {
  try {
    const r = await askSession((f) => graphql.request<{ sessions: { reachable: boolean; reason: string | null; sessions: GqlSession[] } }>(qSessions(f)));
    const rows = r.sessions.sessions.map(toSession);
    // the center answered that its list cannot be trusted: what it does not have now is kept from the last list, as when it cannot be asked
    const sessions = r.sessions.reachable ? rows : [...rows, ...lastList.sessions.filter((old) => !rows.some((s) => s.name === old.name))];
    return keep({ sessions, reachable: r.sessions.reachable, reason: r.sessions.reason });
  } catch (e) {
    return keep({ sessions: lastList.sessions, reachable: false, reason: e instanceof Error ? e.message : String(e) });
  }
}

// -- subscriptions (design 3.3): one stream per kind, shared by every listener -----------------------------------------

/** A change of the center's sessions (`sessionsChanged`: reason + session name). `changed` with an empty name is this client's own "read again". */
export interface SessionsChange {
  reason: string;
  name: string;
  /** `sleepFailed` only: why the sleep request did not end in sleep (short Japanese text from the center). */
  detail?: string | null;
  /** "agent-deleted": the center moved the session to another agent because an agent was removed (not the user's own change). Absent / null otherwise. */
  cause?: string | null;
}

export interface SessionMessage {
  session: string;
  text: string;
  at: string;
}

function sharedStream<T>(open: (emit: (p: T) => void) => () => void) {
  const out = emitter<T>();
  let close: (() => void) | undefined;
  return (handler: Listener<T>): (() => void) => {
    const off = out.on(handler);
    close ??= open(out.emit);
    return () => {
      off();
      if (out.size === 0) {
        close?.();
        close = undefined;
      }
    };
  };
}

/**
 * The center reported a session created / deleted / restored / updated / … (subscription `sessionsChanged`). Nothing is replayed
 * to a new stream, and a change while the stream was down has no event: so every open of the stream (also after a drop) is
 * reported once as `{ reason: "changed", name: "" }` — read the list again.
 */
export const onSessionsChanged = sharedStream<SessionsChange>((emit) =>
  subscribeSessionsChanged(graphql, (c) => {
    // every (re)open of the stream: the center may have been replaced by another version at the same URL, so try every field again
    if (c.reason === "changed" && c.name === "") {
      askSession.forget();
      resetNamedAgentCompat();
      repoSupport.reset();
    }
    emit(c);
  }),
);

/** A session's last message of a turn (subscription `sessionMessage`). */
export const onSessionMessage = sharedStream<SessionMessage>((emit) =>
  graphql.subscribe<{ sessionMessage: SessionMessage }>(S_SESSION_MESSAGE, () => ({}), { onNext: (d) => emit(d.sessionMessage) }),
);

/** An agent the center can use (`agents`): `available: false` has the reason. */
export interface CenterAgent {
  id: string;
  label: string;
  available: boolean;
  reason: string | null;
  capabilities: SessionCapabilities | null;
}

/** The agents of a center that does not have the `agents` query (older than the agent adapters): only claude. */
export const CLAUDE_ONLY_AGENTS: CenterAgent[] = [
  { id: "claude", label: "Claude", available: true, reason: null, capabilities: { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "every-launch" } },
];

/** The agents the center can use. A request of its own (apart from the session list); a center without it answers with claude only. */
export async function fetchAgents(): Promise<CenterAgent[]> {
  try {
    return (await graphql.request<{ agents: CenterAgent[] }>(Q_AGENTS)).agents;
  } catch (e) {
    if (isSchemaRejection(e)) return CLAUDE_ONLY_AGENTS;
    throw e;
  }
}

// -- mutations / queries ----------------------------------------------------------------------------------------------

export interface SessionChange {
  name: string;
  /** 依頼のタイトル。center の sessionChanges が返す。無い時はタイルに change 名だけの 1 段を出す。 */
  title?: string;
  /** change の status（todo / plan / doing / done）。center がまとめて返す。無い・知らない値の時は無く、タイルに札を出さない。 */
  status?: ChangeStatus;
  /** 依頼（requirement）の id。center の sessionChanges が返す。無い（古い center）時は行を開けない。 */
  requirementId?: string;
}

export async function listSessionChanges(session: string): Promise<SessionChange[]> {
  return fetchSessionChanges((query) => graphql.request<{ sessionChanges: SessionChange[] }>(query, { session }));
}

/**
 * Create a session on the center (`createSession`). `settings` is the project settings to start with;
 * `path` is the folder on the center's host (blank / omitted: not sent, the center uses `<workspace>/<name>`).
 * `agent` is the agent to run (omitted / claude: not sent).
 * `repository` is the repository choice (omitted / local: not sent, the center makes a local git).
 */
export const createSession = async (name: string, settings?: ProjectSettings, path?: string, agent?: string, repository?: RepositoryChoice): Promise<Session> => {
  // claude is the default: the argument is not sent for it (a center older than the agents rejects an argument it does not know)
  const other = agent && agent !== DEFAULT_AGENT ? agent : null;
  const repo = repoVar(repository);
  const vars = { name, path: path?.trim() || null, settings: settings ?? null, ...(other ? { agent: other } : {}), ...repo };
  return toSession((await askSession((f) => graphql.request<{ createSession: GqlSession }>(mCreateSession(f, !!other, "repository" in repo), vars))).createSession);
};

/** The `repository` variable of a create: only for 既存 / 新規 (a center before the argument is then never sent it for a local git). */
const repoVar = (r?: RepositoryChoice): { repository?: RepositoryChoice } => (r && r.mode !== "local" ? { repository: r } : {});

/** Create a session with a named agent (`agentId`, its kind decides the agent). For a non-default named agent only. */
export const createSessionWithAgentId = async (name: string, agentId: string, settings?: ProjectSettings, path?: string, model?: string | null, repository?: RepositoryChoice): Promise<Session & { modelPassed: boolean }> => {
  const repo = repoVar(repository);
  const withRepo = "repository" in repo;
  const vars = { name, path: path?.trim() || null, settings: settings ?? null, agentId, ...repo };
  if (model) {
    try {
      const r = await askSession((f) => graphql.request<{ createSession: GqlSession }>(mCreateSessionWithAgentId(f, true, withRepo), { ...vars, model }));
      return { ...toSession(r.createSession), modelPassed: true };
    } catch (e) {
      // a center without the `model` argument rejects the document (it did not run): create as before, the caller sets the model afterwards
      if (!(isSchemaRejection(e) && /argument "model"|"model" on type "Mutation"|Unknown argument/i.test(e instanceof Error ? e.message : String(e))) || /"repository"/.test(e instanceof Error ? e.message : String(e))) throw e;
    }
  }
  return { ...toSession((await askSession((f) => graphql.request<{ createSession: GqlSession }>(mCreateSessionWithAgentId(f, false, withRepo), vars))).createSession), modelPassed: false };
};

/**
 * Rename and / or change the folder of a session on the center (`updateSession`). `move` counts with `path` only:
 * true moves the current folder to the new place, false only makes the new folder. Returns the updated session.
 */
export const updateSession = async (name: string, change: { newName?: string; path?: string; move?: boolean }): Promise<Session> =>
  toSession(
    (
      await askSession((f) =>
        graphql.request<{ updateSession: GqlSession }>(mUpdateSession(f), {
          name,
          newName: change.newName?.trim() || null,
          path: change.path?.trim() || null,
          move: change.path?.trim() ? (change.move ?? null) : null,
        }),
      )
    ).updateSession,
  );

/** `sleepSession`'s answer: it takes the request and returns at once (`pending`); the sleep itself arrives as `sessionsChanged` (reason `sleep`). */
export interface SleepSessionResult {
  name: string;
  state: string | null;
  accepted: boolean | null;
  sleeping: boolean | null;
  pending: boolean | null;
}

/** Ask the center to put a session to sleep (`sleepSession`). A refusal comes back as an error (the caller shows it). */
export const sleepSession = async (name: string, acknowledgeUnknownBackground = false): Promise<SleepSessionResult> =>
  (await (acknowledgeUnknownBackground ? graphql.request<{ sleepSession: SleepSessionResult }>(M_SLEEP_SESSION_ACK, { name, ack: true }) : graphql.request<{ sleepSession: SleepSessionResult }>(M_SLEEP_SESSION, { name }))).sleepSession;

/** Stop a session's claude without a handoff (`stopSession`). An older center (no such mutation) gets `STOP_NEEDS_UPDATE`. */
export const stopSession = (name: string): Promise<void> => stopSessionWith((doc, vars) => graphql.request(doc, vars), name);

/** Wake a sleeping session (`wakeSession`): its claude starts as a new conversation and the center hands it the sleep handoff. Called when the session is opened. */
export const wakeSession = async (name: string): Promise<Session> =>
  toSession((await askSession((f) => graphql.request<{ wakeSession: GqlSession }>(mWakeSession(f), { name }))).wakeSession);

/**
 * For the add dialog's folder field: the center's default parent folder (`centerInfo.workspace`) and whether this PC's folder
 * dialog applies (a shell that can pick a folder, and the center is the one it started itself: the folder is on this PC).
 */
export async function sessionPathHints(): Promise<SessionPathHints> {
  const [info, conn] = await Promise.all([
    graphql.request<{ centerInfo: { workspace: string | null } }>(Q_CENTER_INFO),
    centerConnection().catch(() => undefined),
  ]);
  return { workspace: info.centerInfo.workspace, canPick: getPlatform().centerSidecar !== false && conn?.source === "sidecar" };
}

/** The project settings of a session, kept by the center (`sessionSettings`). `{}` when none. */
export const getSessionSettings = async (name: string): Promise<ProjectSettings> =>
  toSettings((await graphql.request<{ sessionSettings: ProjectSettings }>(Q_SESSION_SETTINGS, { name })).sessionSettings);

/** Merge `settings` into the session's project settings on the center; `null` removes an item. Returns the whole settings after. */
export const updateSessionSettings = async (name: string, settings: ProjectSettings): Promise<ProjectSettings> =>
  toSettings((await graphql.request<{ updateSessionSettings: ProjectSettings }>(M_UPDATE_SESSION_SETTINGS, { name, settings })).updateSessionSettings);
