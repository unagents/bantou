import { checkAgentSelection, isValidModelId, isValidPluginId } from "@agent-hand/bantou-protocol";
import type { AgentSelection } from "@agent-hand/bantou-protocol";
import type { KnownServerInfo, ServerCapabilityEntry, ServerLink } from "./server-link.js";
import type { RemoteAgentRef, SessionManager } from "./sessions.js";

/**
 * リモートの Server で動かすエージェントとモデルの選択（session × server）。保存と、起動の直前の照合。
 * 表は docs/design/remote-agent-selection.md。
 */

/** 選択の状態。usable 以外は起動を送らない。 */
export type RemoteAgentState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model";
/** 起動・保存を断る理由の種類。 */
export type RemoteAgentRefusalKind = Exclude<RemoteAgentState, "usable"> | "model-conflict" | "out-of-scope";

export class RemoteAgentRefusal extends Error {
  constructor(readonly kind: RemoteAgentRefusalKind, message: string) {
    super(`[${kind}] ${message}`);
    this.name = "RemoteAgentRefusal";
  }
}

const WORDING: Record<Exclude<RemoteAgentState, "usable">, (server: string, sel: { pluginId: string; modelId: string }) => string> = {
  unreachable: (server) => `server「${server}」から server-info の答えが無い（切れている・時間切れ）ので、選んだエージェントを照らせない。送らない（別の server・別のモデル・Claude には替えない）`,
  "unsupported-server": (server) => `server「${server}」はエージェントの選択に対応していない（能力の通知が無い）。選択を送ると黙って Claude が起動し得るので送らない。選択を消せば、今までの形で送れる`,
  "unknown-plugin": (server, sel) => `server「${server}」が今動かせるエージェントに「${sel.pluginId}」が無い。送らない（選び直すか、選択を消す）`,
  "unknown-model": (server, sel) => `server「${server}」の「${sel.pluginId}」に、モデル「${sel.modelId}」が無い。送らない（選び直すか、選択を消す）`,
};

/** 能力の通知は在るが読めない時の文。理由の種類は unsupported-server のまま（通知が無い時と、する事が違うので文だけ分ける）。 */
const unreadableMessage = (server: string): string => `server「${server}」の能力の通知を、この Center では読めない（Center の更新が要る事が在る）。選択を照らせないので送らない`;

/**
 * server の今の答え（undefined = 答えが無い）で選択を照らす。保存・表示・起動の直前の全部がこれを使う。
 * 能力の通知の有無と中身だけで決め、版の番号は見ない。message は usable の時 null。
 */
export function judgeSelection(info: Pick<KnownServerInfo, "workerCapabilities" | "capabilitiesUnreadable"> | undefined, server: string, sel: { pluginId: string; modelId: string }): { state: "usable"; message: null } | { state: Exclude<RemoteAgentState, "usable">; message: string } {
  if (info === undefined) return { state: "unreachable", message: WORDING.unreachable(server, sel) };
  const r = checkAgentSelection(info.workerCapabilities, toAgentSelection(sel));
  if (r.ok) return { state: "usable", message: null };
  const unreadable = r.reason === "unsupported-server" && (info.capabilitiesUnreadable === true || info.workerCapabilities !== undefined);
  return { state: r.reason, message: unreadable ? unreadableMessage(server) : WORDING[r.reason](server, sel) };
}

export function toAgentSelection(sel: { pluginId: string; modelId: string }): AgentSelection {
  return { version: 1, pluginId: sel.pluginId, modelId: sel.modelId };
}

export interface RemoteAgentStatus extends RemoteAgentRef {
  state: RemoteAgentState;
  /** 断る時の分かる文（usable は null）。 */
  message: string | null;
}

export interface RemoteAgents {
  /** 使える Server の一覧と能力と状態（つながっている server には毎回 server-info を聞く）。 */
  servers(): Promise<{ brokerError: string | null; servers: ServerCapabilityEntry[] }>;
  /** session の保存した選択と、今の状態（server ごとに新しく聞く）。 */
  statuses(session: string): Promise<RemoteAgentStatus[]>;
  /** 今の能力で照らして保存する。断る時は RemoteAgentRefusal（保存しない）。 */
  save(session: string, server: string, pluginId: string, modelId: string): Promise<RemoteAgentStatus[]>;
  /** 消す（無ければ何もしない）。 */
  remove(session: string, server: string): Promise<RemoteAgentStatus[]>;
  /** 起動の直前の選択（無ければ undefined）。 */
  selectionOf(session: string, server: string): RemoteAgentRef | undefined;
}

export function createRemoteAgents(opts: { link: ServerLink; sessions: Pick<SessionManager, "remoteAgentsOf" | "setRemoteAgent" | "serversOf"> }): RemoteAgents {
  const { link, sessions } = opts;
  const statusOfRef = (ref: RemoteAgentRef, entry: ServerCapabilityEntry | undefined): RemoteAgentStatus => {
    const info = !entry || entry.state === "unknown" ? undefined : { ...(entry.capabilities ? { workerCapabilities: entry.capabilities } : {}), ...(entry.unreadable ? { capabilitiesUnreadable: true as const } : {}) };
    return { ...ref, ...judgeSelection(info, ref.server, ref) };
  };
  const statuses = async (session: string): Promise<RemoteAgentStatus[]> => {
    const refs = sessions.remoteAgentsOf(session);
    if (refs.length === 0) return [];
    const list = await link.listCapabilities();
    return refs.map((r) => statusOfRef(r, list.servers.find((e) => e.name === r.server)));
  };
  return {
    servers: () => link.listCapabilities(),
    statuses,
    async save(session, server, pluginId, modelId) {
      if (server.length === 0 || server.includes("\0")) throw new Error("server が不正（空・NUL 文字は不可）");
      if (!isValidPluginId(pluginId)) throw new Error("pluginId が不正");
      if (!isValidModelId(modelId)) throw new Error("modelId が不正");
      const allowed = sessions.serversOf(session);
      if (allowed !== undefined && !allowed.includes(server)) throw new RemoteAgentRefusal("out-of-scope", `server「${server}」はこの session の servers の範囲に無い`);
      const r = judgeSelection(await link.freshServerInfo(server), server, { pluginId, modelId });
      if (r.state !== "usable") throw new RemoteAgentRefusal(r.state, r.message);
      await sessions.setRemoteAgent(session, server, { pluginId, modelId });
      return statuses(session);
    },
    async remove(session, server) {
      await sessions.setRemoteAgent(session, server, null);
      return statuses(session);
    },
    selectionOf: (session, server) => sessions.remoteAgentsOf(session).find((r) => r.server === server),
  };
}
