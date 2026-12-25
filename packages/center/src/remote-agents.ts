import { checkAgentSelection, isValidModelId, isValidPluginId, supportsLaunchSchema } from "@agent-hand/bantou-protocol";
import type { AgentSelection } from "@agent-hand/bantou-protocol";
import type { KnownServerInfo, ServerCapabilityEntry, ServerLink } from "./server-link.js";
import { brief, isPlainName, NAME_MAX, type RemoteAgentItem, type RemoteAgentRecord, type RemoteAgentRef } from "./remote-agent-record.js";
import type { SessionManager } from "./sessions.js";
import { isBuiltinKind } from "./agent-catalogs.js";

/**
 * リモートの Server で動かすエージェントとモデルの選択（session × server）。保存と、起動の直前の照合。
 * 表は docs/design/remote-agent-selection.md。
 */

/** 今の能力で照らした結果。usable 以外は起動を送らない。 */
export type JudgedState = "usable" | "unreachable" | "unsupported-server" | "unknown-plugin" | "unknown-model";
/** 保存した選択の、表示の状態。照らした結果に、out-of-scope（session の servers の範囲の外。聞かない）・checking（聞いている途中）・unreadable（記録を読めないので起動を止めている。聞かない）が加わる。 */
export type RemoteAgentState = JudgedState | "out-of-scope" | "checking" | "unreadable";
/** 起動・保存を断る理由の種類。 */
export type RemoteAgentRefusalKind = Exclude<JudgedState, "usable"> | "out-of-scope" | "model-conflict" | "settings-changed" | "unreadable";

export class RemoteAgentRefusal extends Error {
  /** text = 種類の印の付かない文。 */
  constructor(readonly kind: RemoteAgentRefusalKind, readonly text: string) {
    super(`[${kind}] ${text}`);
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

const NAMELESS_ROW_TEXT = "この session のエージェントの選択の記録に、どの server の物か読めない物が在る。黙って Claude を起動しないように、この session からはどの server にも送らない。この行を消すと直る";
const namelessText = (server: string): string => `この session のエージェントの選択の記録に、どの server の物か読めない記録が在るので、server「${server}」にも送らない（黙って Claude を起動しない）。設定の画面で、server の名前の無い行を消すと直る`;
const brokenText = (server: string, why: "shape" | "duplicate"): string =>
  `server「${server}」のエージェントの選択の記録${why === "duplicate" ? "が 2 つ以上在る（どちらを使うか決められない）" : "を読めない"}。黙って Claude を起動しないように、この server には送らない。設定の画面で、この server の選択を選び直すか、消すと直る`;

/** 選択か、読めない記録を 1 つでも持つか（持たない session の起動は、今までと同じ道を通る）。 */
export const hasSelection = (rec: RemoteAgentRecord): boolean => rec.nameless || rec.items.length > 0;

/** 起動の前に、server（登録の名前）の保存した選択を引く。無ければ undefined。読めない記録が在れば RemoteAgentRefusal を投げる（「無し」と見ない）。 */
export function selectionIn(rec: RemoteAgentRecord, server: string): RemoteAgentRef | undefined {
  if (rec.nameless) throw new RemoteAgentRefusal("unreadable", namelessText(brief(server)));
  const item = rec.items.find((i) => i.server === server);
  if (item !== undefined && item.ref === undefined) throw new RemoteAgentRefusal("unreadable", brokenText(server, item.why));
  return item?.ref;
}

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

/** Center のカタログの今の採用の状態（launch の version 2 の選択に載せる版と revision の出所）。 */
export interface AdoptedCatalog {
  revision: number;
  plugins: ReadonlyArray<{ pluginId: string; pluginVersion: string; enabled: boolean }>;
}

export type NegotiatedSelection =
  | { ok: true; agentSelection: AgentSelection; /** version 2 の時だけ（launch の requestId）。 */ requestId?: string }
  | { ok: false; kind: Exclude<JudgedState, "usable" | "unreachable">; message: string };

/**
 * launch に載せる選択の形を、相手の能力と Center のカタログの採用の状態から決める（2.6.0）。judgeSelection で usable と出た後に呼ぶ。
 * - カタログに採用の無い plugin（カタログを渡されない時も）: 従来の組み込み（isLegacyBuiltin が true。既定は agent-catalogs の明示の分岐）だけ、今までの version 1。
 *   それ以外（Kuroco の採用が要る plugin）は、採用版を保証できないので送らない（version 1 へ黙って落とさない）。
 * - 採用は在るが、カタログの revision が 1 未満: 版を保証できないので送らない。
 * - カタログに採用の在る plugin: 版を保証する為に version 2（採用版・catalogRevision・requestId）。相手の能力に 2 が無ければ送らない（旧い Server は version 2 を自分では断らず、version 1 では採用版を保証できない）。
 * - 採用は在るが無効: 送らない。
 */
export function negotiateSelection(capabilities: unknown, server: string, sel: { pluginId: string; modelId: string }, catalog: AdoptedCatalog | undefined, newRequestId: () => string, isLegacyBuiltin: (pluginId: string) => boolean = isBuiltinKind): NegotiatedSelection {
  const adopted = catalog?.plugins.find((p) => p.pluginId === sel.pluginId);
  if (catalog === undefined || adopted === undefined) {
    if (isLegacyBuiltin(sel.pluginId)) return { ok: true, agentSelection: toAgentSelection(sel) };
    return { ok: false, kind: "unknown-plugin", message: `エージェント「${sel.pluginId}」は Center のカタログに採用が無い（${catalog === undefined ? "カタログを読めない" : "項目が無い"}）。組み込みではないので、採用版を保証できない。${NO_SWAP}（カタログで採用するか、選び直す）` };
  }
  if (!Number.isSafeInteger(catalog.revision) || catalog.revision < 1) {
    return { ok: false, kind: "unknown-plugin", message: `Center のカタログの revision（${String(catalog.revision)}）が定まっていない。エージェント「${sel.pluginId}」の採用版 ${adopted.pluginVersion} で動く事を保証できないので${NO_SWAP}` };
  }
  if (!adopted.enabled) return { ok: false, kind: "unknown-plugin", message: `エージェント「${sel.pluginId}」は Center のカタログで無効になっている。${NO_SWAP}（有効に戻すか、選び直す）` };
  if (!supportsLaunchSchema(capabilities, 2)) {
    return { ok: false, kind: "unsupported-server", message: `server「${server}」は version 2 の選択（採用版の指定）に対応していない。エージェント「${sel.pluginId}」の採用版 ${adopted.pluginVersion} で動く事を保証できないので${NO_SWAP}。Server の更新が要る` };
  }
  const v2: AgentSelection = { version: 2, pluginId: sel.pluginId, modelId: sel.modelId, pluginVersion: adopted.pluginVersion, catalogRevision: catalog.revision };
  const r = checkAgentSelection(capabilities, v2);
  if (!r.ok) return { ok: false, kind: r.reason, message: `server「${server}」は、エージェント「${sel.pluginId}」/ モデル「${sel.modelId}」の version 2 の選択を受けられない（${r.reason}）。${NO_SWAP}` };
  return { ok: true, agentSelection: v2, requestId: newRequestId() };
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
  /**
   * session の保存した選択と、今の状態（選択の在る、範囲の中の server だけに聞く。答えの遅い server は checking で先に返す）。
   * 読めない記録は unreadable の行（pluginId・modelId は空）で出す。どの server の物か読めない物は先頭の server が空の行で、在る間はほかの行も全部 unreadable（送れないので usable と見せない）。
   */
  statuses(session: string): Promise<RemoteAgentStatus[]>;
  /** 今の能力で照らして保存する。断る時は RemoteAgentRefusal（保存しない）。 */
  save(session: string, server: string, pluginId: string, modelId: string): Promise<RemoteAgentStatus[]>;
  /** 消す（無ければ何もしない）。server が空文字 = どの server の物か読めない記録を消す。 */
  remove(session: string, server: string): Promise<RemoteAgentStatus[]>;
}

export function createRemoteAgents(opts: {
  link: Pick<ServerLink, "freshServerInfo" | "listCapabilities">;
  sessions: Pick<SessionManager, "remoteAgentRecordOf" | "remoteAgentsOf" | "setRemoteAgent" | "serversOf"> & Partial<Pick<SessionManager, "whenLoaded">>;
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
    // 読み終える前の「選択が無い・範囲の指定が無い」を信じない
    await sessions.whenLoaded?.();
    const rec = sessions.remoteAgentRecordOf(session);
    const unreadable = (i: RemoteAgentItem, message: string): RemoteAgentStatus => ({ server: i.server, pluginId: i.ref?.pluginId ?? "", modelId: i.ref?.modelId ?? "", state: "unreadable", message });
    if (rec.nameless) return [{ server: "", pluginId: "", modelId: "", state: "unreadable", message: NAMELESS_ROW_TEXT }, ...rec.items.map((i) => unreadable(i, i.ref === undefined ? brokenText(i.server, i.why) : namelessText(i.server)))];
    const ask = rec.items.filter((i) => i.ref !== undefined && inScope(session, i.server)).map((i) => i.server);
    const list = ask.length > 0 ? await link.listCapabilities({ servers: ask }) : undefined;
    void list?.later?.then((changed) => changed && tellSettled(session));
    return rec.items.map((i) => {
      if (i.ref === undefined) return unreadable(i, brokenText(i.server, i.why));
      return ask.includes(i.server) ? statusOfRef(i.ref, list?.servers.find((e) => e.name === i.server)) : { ...i.ref, state: "out-of-scope", message: outOfScopeText(i.server) };
    });
  };
  /** 画面・GraphQL から渡された名前。渡された文字は、文にも log にも載せない。 */
  const checkName = (what: string, v: string): void => {
    if (!isPlainName(v)) throw new Error(`${what} が不正（1〜${NAME_MAX} 文字。制御文字は不可）`);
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
      checkName("session", session);
      checkName("server", server);
      if (!isValidPluginId(pluginId)) throw new Error("pluginId が不正");
      if (!isValidModelId(modelId)) throw new Error("modelId が不正");
      await sessions.whenLoaded?.();
      assertInScope(session, server);
      const r = judgeSelection(await link.freshServerInfo(server), server, { pluginId, modelId });
      if (r.state !== "usable") throw new RemoteAgentRefusal(r.state, r.message);
      // 答えを待つ間に範囲が変わった事が在る
      assertInScope(session, server);
      await sessions.setRemoteAgent(session, server, { pluginId, modelId });
      return statuses(session);
    },
    async remove(session, server) {
      checkName("session", session);
      if (server !== "") checkName("server", server);
      await sessions.setRemoteAgent(session, server, null);
      return statuses(session);
    },
  };
}
