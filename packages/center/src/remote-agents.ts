import { checkAgentSelection, isValidModelId, isValidPluginId } from "@agent-hand/bantou-protocol";
import type { AgentSelection } from "@agent-hand/bantou-protocol";
import type { KnownServerInfo, ServerCapabilityEntry, ServerLink } from "./server-link.js";
import type { RemoteAgentRef, SessionManager } from "./sessions.js";

/**
 * リモートの Server で動かすエージェントとモデルの選択（session × server）。保存と、起動の直前の照合。
 * 表は docs/design/remote-agent-selection.md。
 */

/** 今の能力で照らした結果。usable 以外は起動を送らない。 */
export type JudgedState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model";
/** 保存した選択の、表示の状態。照らした結果に、out-of-scope（session の servers の範囲の外。聞かない）と checking（聞いている途中）が加わる。 */
export type RemoteAgentState = JudgedState | "out-of-scope" | "checking";
/** 起動・保存を断る理由の種類。 */
export type RemoteAgentRefusalKind = Exclude<JudgedState, "usable"> | "out-of-scope" | "model-conflict" | "settings-changed";

export class RemoteAgentRefusal extends Error {
  constructor(readonly kind: RemoteAgentRefusalKind, message: string) {
    super(`[${kind}] ${message}`);
    this.name = "RemoteAgentRefusal";
  }
}

const NO_SWAP = "送らない（別の server・別のモデル・Claude には替えない）";
/** 能力の通知が無い・在るが読めない（する事が違うので文を分ける）。選択の状態と、server の一覧の message の両方が使う。 */
const unsupportedText = (server: string, unreadable: boolean): string =>
  unreadable ? `server「${server}」の能力の通知を、この Center では読めない（Center の更新が要る事が在る）` : `server「${server}」はエージェントの選択に対応していない（能力の通知が無い）`;
const checkingText = (server: string): string => `server「${server}」に今の能力を聞いている途中（まだ答えが無い）`;
/** why = server-link が返す本当の訳（時間切れ・broker に居ない・別の host に同じ名前が在る など）。 */
const unknownText = (server: string, why: string): string => `server「${server}」の今の能力が分からない: ${why}`;
const outOfScopeText = (server: string): string => `server「${server}」は、この session の「使う server」の範囲（settings.servers）の外に在る。この server へは送れない（範囲に戻すか、選択を消す）`;

/**
 * server の今の答えで選択を照らす。保存・表示・起動の直前の全部がこれを使う。
 * 能力の通知の有無と中身だけで決め、版の番号は見ない。message は usable の時 null。
 */
export function judgeSelection(
  answer: { ok: true; info: Pick<KnownServerInfo, "workerCapabilities" | "capabilitiesUnreadable"> } | { ok: false; why: string },
  server: string,
  sel: { pluginId: string; modelId: string },
): { state: "usable"; message: null } | { state: Exclude<JudgedState, "usable">; message: string } {
  if (!answer.ok) return { state: "unreachable", message: `${unknownText(server, answer.why)}。選んだエージェントを照らせないので${NO_SWAP}` };
  const r = checkAgentSelection(answer.info.workerCapabilities, toAgentSelection(sel));
  if (r.ok) return { state: "usable", message: null };
  switch (r.reason) {
    case "unsupported-server": {
      const unreadable = answer.info.capabilitiesUnreadable === true || answer.info.workerCapabilities !== undefined;
      return { state: r.reason, message: `${unsupportedText(server, unreadable)}。${unreadable ? "選択を照らせないので送らない" : "選択を送ると黙って Claude が起動し得るので送らない。選択を消せば、今までの形で送れる"}` };
    }
    case "unknown-plugin":
      return { state: r.reason, message: `server「${server}」が今動かせるエージェントに「${sel.pluginId}」が無い。送らない（選び直すか、選択を消す）` };
    case "unknown-model":
      return { state: r.reason, message: `server「${server}」の「${sel.pluginId}」に、モデル「${sel.modelId}」が無い。送らない（選び直すか、選択を消す）` };
  }
}

export function toAgentSelection(sel: { pluginId: string; modelId: string }): AgentSelection {
  return { version: 1, pluginId: sel.pluginId, modelId: sel.modelId };
}

export interface RemoteAgentStatus extends RemoteAgentRef {
  state: RemoteAgentState;
  /** usable 以外の分かる文（usable は null）。 */
  message: string | null;
}
/** server の能力の一覧の 1 行。message = known 以外の分かる文（known は null）。 */
export interface RemoteAgentServerView extends ServerCapabilityEntry {
  message: string | null;
}

export interface RemoteAgents {
  /** 使える Server の一覧と能力と状態（表示の為の読み。答えの遅い server は checking で先に返す）。 */
  servers(): Promise<{ brokerError: string | null; servers: RemoteAgentServerView[] }>;
  /** session の保存した選択と、今の状態（選択の在る、範囲の中の server だけに聞く。答えの遅い server は checking で先に返す）。 */
  statuses(session: string): Promise<RemoteAgentStatus[]>;
  /** 今の能力で照らして保存する。断る時は RemoteAgentRefusal（保存しない）。 */
  save(session: string, server: string, pluginId: string, modelId: string): Promise<RemoteAgentStatus[]>;
  /** 消す（無ければ何もしない）。 */
  remove(session: string, server: string): Promise<RemoteAgentStatus[]>;
  /** 起動の直前の選択（無ければ undefined）。 */
  selectionOf(session: string, server: string): RemoteAgentRef | undefined;
}

export function createRemoteAgents(opts: {
  link: Pick<ServerLink, "freshServerInfo" | "listCapabilities">;
  sessions: Pick<SessionManager, "remoteAgentsOf" | "setRemoteAgent" | "serversOf">;
  /** statuses を途中（checking など）で返した session の、残りの照合が済んで状態が変わった時に呼ぶ（画面はもう一度読む）。 */
  onSettled?: (session: string) => void;
}): RemoteAgents {
  const { link, sessions } = opts;
  const inScope = (session: string, server: string): boolean => {
    const allowed = sessions.serversOf(session);
    return allowed === undefined || allowed.includes(server);
  };
  const assertInScope = (session: string, server: string): void => {
    if (!inScope(session, server)) throw new RemoteAgentRefusal("out-of-scope", outOfScopeText(server));
  };
  const statusOfRef = (ref: RemoteAgentRef, entry: ServerCapabilityEntry | undefined): RemoteAgentStatus => {
    if (entry?.state === "checking") return { ...ref, state: "checking", message: checkingText(ref.server) };
    if (!entry || entry.state === "unknown") return { ...ref, ...judgeSelection({ ok: false, why: entry?.why ?? "答えが無い" }, ref.server, ref) };
    const info = { ...(entry.capabilities ? { workerCapabilities: entry.capabilities } : {}), ...(entry.unreadable ? { capabilitiesUnreadable: true as const } : {}) };
    return { ...ref, ...judgeSelection({ ok: true, info }, ref.server, ref) };
  };
  /** 同じ時に済んだ物は session ごとに 1 回にまとめて知らせる。 */
  const settled = new Set<string>();
  const tellSettled = (session: string): void => {
    if (settled.size === 0) {
      setImmediate(() => {
        const names = [...settled];
        settled.clear();
        for (const n of names) if (sessions.remoteAgentsOf(n).length > 0) opts.onSettled?.(n);
      });
    }
    settled.add(session);
  };
  const statuses = async (session: string): Promise<RemoteAgentStatus[]> => {
    const refs = sessions.remoteAgentsOf(session).map((ref) => ({ ref, asked: inScope(session, ref.server) }));
    const ask = refs.filter((r) => r.asked).map((r) => r.ref.server);
    const list = ask.length > 0 ? await link.listCapabilities({ servers: ask }) : undefined;
    void list?.later?.then((changed) => changed && tellSettled(session));
    return refs.map(({ ref, asked }) => (asked ? statusOfRef(ref, list?.servers.find((e) => e.name === ref.server)) : { ...ref, state: "out-of-scope", message: outOfScopeText(ref.server) }));
  };
  const serverMessage = (e: ServerCapabilityEntry): string | null => {
    switch (e.state) {
      case "known":
        return null;
      case "unsupported":
        return unsupportedText(e.name, e.unreadable === true);
      case "checking":
        return checkingText(e.name);
      case "unknown":
        return unknownText(e.name, e.why ?? "答えが無い");
    }
  };
  return {
    async servers() {
      const { brokerError, servers } = await link.listCapabilities();
      return { brokerError, servers: servers.map((e) => ({ ...e, message: serverMessage(e) })) };
    },
    statuses,
    async save(session, server, pluginId, modelId) {
      if (server.length === 0 || server.includes("\0")) throw new Error("server が不正（空・NUL 文字は不可）");
      if (!isValidPluginId(pluginId)) throw new Error("pluginId が不正");
      if (!isValidModelId(modelId)) throw new Error("modelId が不正");
      assertInScope(session, server);
      const r = judgeSelection(await link.freshServerInfo(server), server, { pluginId, modelId });
      if (r.state !== "usable") throw new RemoteAgentRefusal(r.state, r.message);
      // 答えを待つ間に範囲が変わった事が在る
      assertInScope(session, server);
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
