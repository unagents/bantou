import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createBrokerClient, createMessengerClient, loadConfig as loadMessengerConfig, resolveBroker } from "@unagents/messenger-client";
import { messageKey } from "./message-key.js";
import type { ClientConfig } from "@unagents/messenger-client";
import { isMaxParallelState, MESSENGER_PROTOCOL, parseCenterInfoRequest, parseMaxParallelReply, parseServerInfoReply, readWorkerCapabilities } from "@agent-hand/bantou-protocol";
import type { AgentSelection, AnswerMessage, ApproveMessage, CenterEndpoint, CenterInfoMessage, LaunchMessage, MaxParallelMessage, MaxParallelState, RejectMessage, SchemaDiscovery, WorkerCapabilities, ServerInfoMessage, ServerInfoReply, StopMessage } from "@agent-hand/bantou-protocol";
import type { Logger } from "./log.js";

/** messenger の meta（protocol 名と version）。 */
export interface LinkMeta {
  protocol: string;
  version: string;
}

/** listPeers が返す peer のうち link が使う部分。 */
export interface LinkPeer {
  id: string;
  name: string;
  summary?: string;
  hostname?: string;
  /** 登録した process の作業 dir と pid（broker の登録の情報）。 */
  cwd?: string;
  pid?: number;
  /** broker が付ける登録時刻（ISO 8601）。同名 peer の新旧判定に使う。 */
  registered_at?: string;
  last_seen?: string;
  /** peer が declare している protocol（name + version）。 */
  protocols?: { name: string; version: string }[];
}

/** server_list の 1 行: protocol「bantou」で broker に登録されている peer。 */
export interface ServerListEntry {
  name: string;
  host: string | null;
  /** peer が declare している protocol「bantou」の版。 */
  protocol: string | null;
  last_seen: string | null;
}

/** 受信 message のうち link が使う部分。 */
export interface LinkInbound {
  from_id?: string;
  from_name: string;
  text: string;
  mode?: string;
  meta?: LinkMeta | null;
}

/**
 * 起床の直前の印。眠らせた claude の peer 登録は broker に最大約 60 秒残る。起床後に送る先は「印より後に登録された peer」だけにする（古い peer へ送ると ok になって消える）。
 * since は broker が付けた registered_at の時刻、exclude は印の時点にいた同名 peer の id。
 */
export interface PeerMark {
  exclude: ReadonlySet<string>;
  since?: string;
}

/** takeUnread が引き取った message（本文は log に出さない）。 */
export interface TakenMessage {
  id: number;
  from_name: string;
  text: string;
  /** 送り手の peer id と送った時刻（broker が付けた物。重複除きの鍵に使う。message-key.ts）。 */
  from_id?: string;
  sent_at?: string;
}

/** broker の POST（テストで差し替える）。 */
export type BrokerPost = (path: string, body: unknown, timeoutMs: number) => Promise<unknown>;

/** link が使う messenger client の最小形（テストで偽物に差し替える）。 */
export interface LinkClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  send(to: string, text: string, delivery?: "pull" | "push", meta?: LinkMeta): Promise<unknown>;
  listPeers?(scope?: "all" | "host" | "directory" | "repo", filter?: { protocol?: string; version?: string }): Promise<LinkPeer[]>;
  onMessage(handler: (m: LinkInbound) => void | Promise<void>): () => void;
  /** 自分の peer 状態（実 client のみ）。 */
  peer?: { id: string | null };
}

/** launch の入力（center が組み立てる。本文の protocol / callType / order は link が付ける）。 */
export interface LaunchInput {
  parentId: string;
  /** 省略すると launch に model を入れない。 */
  model?: string;
  prompt: string;
  ws: string;
  /** center の居場所（候補の全部）。省略すると launch に center を入れない。 */
  center?: CenterEndpoint;
  /** 省略すると launch に schema を入れない。 */
  schema?: SchemaDiscovery;
  /** worker の claude に足す引数（protocol 2.3.0）。省略すると launch に workerArgs を入れない。 */
  workerArgs?: string[];
  /** 2.5.0: 動かすエージェントとモデル。在る時は呼び出し側が model・workerArgs を渡さない。省略すると launch に入れない（今までと同じ）。 */
  agentSelection?: AgentSelection;
}

/**
 * server-info の答えの控え。この Center が知っている項目だけを持つ（workerCapabilities は既知の key の写し）。
 * capabilitiesUnreadable = 能力の通知は在ったが、この Center では読めない（知らない launchSchemaVersion・既知の key の形が違う）。通知が無い時は付かない。
 */
export interface KnownServerInfo extends ServerInfoReply {
  capabilitiesUnreadable?: true;
}

/** reply の入力。 */
export interface ReplyInput {
  sessionId: string;
  order: "answer" | "approve" | "reject";
  content?: string;
}

/**
 * center -> server の送信と、server-info の答えの受信。protocol「bantou」の本文は JSON 1 つ、meta = MESSENGER_PROTOCOL。
 * 宛先は agent-messenger の名前（server の名前）。送る前に broker の表で同じ名前の peer の id に解決し、id で送る（解決できなければ名前のまま）。送った事だけを返す（server からの返しは cap の名前に直接届くので、center は受けない）。
 */
export interface ServerLink {
  /** center の agent-messenger 上の名前。 */
  readonly name: string;
  /** broker に繋ぐ。同名が既に在る等で登録に失敗したら投げる（起動しない）。 */
  connect(): Promise<void>;
  /**
   * 起動の時の接続。同じ名前の error だけ投げる（起動しない）。broker に届かない等の他の失敗は投げず、30 秒ごとに繋ぎ直す
   * （繋がるまで remote の送受信は出来ない）。close で繋ぎ直しを止める。
   */
  connectKeeping(): Promise<void>;
  launch(server: string, input: LaunchInput): Promise<void>;
  stop(server: string, parentId: string): Promise<void>;
  reply(server: string, input: ReplyInput): Promise<void>;
  /** server-info を送る（答えは onMessage で受け、serverVersionOf に控える）。 */
  requestServerInfo(server: string): Promise<void>;
  /** messenger に繋がっているか（connectKeeping が繋ぎ直している間は false）。 */
  connected(): boolean;
  /** center-info（center の居場所の知らせ）を送る。server は答えない。 */
  sendCenterInfo(server: string, center: CenterEndpoint): Promise<void>;
  /** server からの center-info の聞き直し（center 無し）を受けた時に呼ぶ関数を置く（1 個。置き直すと入れ替わる）。引数は送り主の名前。 */
  onCenterInfoRequest(fn: (from: string) => void): void;
  /** server-info の答えで控えた、server（名前）の npm bantou の版。未取得は undefined。 */
  serverVersionOf(server: string): string | undefined;
  /** server-info の答えの控え（未取得は undefined）。 */
  serverInfoOf(server: string): KnownServerInfo | undefined;
  /**
   * server-info を今送って、**その答え**を返す（控えで済ませない）。送れない・時間切れ・broker に居ない時は undefined（古い控えは返さず、控えの能力も捨てる）。
   */
  freshServerInfo(server: string, timeoutMs?: number): Promise<KnownServerInfo | undefined>;
  /**
   * 使える Server の一覧と能力（2.5.0）。つながっている server には毎回 server-info を聞く。切れた・答えが無い server の能力は捨てて state=unknown にする（古い値を使わせない）。
   * 投げない（broker に聞けなければ brokerError に訳）。
   */
  listCapabilities(timeoutMs?: number): Promise<ServerCapabilityList>;
  /**
   * center が知っている server（broker に居る物と、server-info の控えの在る物）ごとの同時実行数。
   * つながっている server には毎回 server-info を送り（server ごとに並べて）、答えを timeoutMs（既定 5 秒）まで待つ。答えが来なければ控えを使う。
   * 投げない（broker の一覧を取れなければ控えだけで、connected は false、一覧の外の brokerError に訳を入れる。行が 0 でも brokerError は返る）。
   */
  listMaxParallel(timeoutMs?: number): Promise<ServerMaxParallelList>;
  /**
   * server の同時実行数を変える（protocol 2.4.0 max-parallel）。value は 1〜32 の整数か null（既定に戻す）。
   * 範囲外・つながっていない・broker に聞けない・対応していない（server-info に maxParallel が無い）server には送らずに投げる。控えに maxParallel が無ければ server-info を取り直してから判断する。
   * 送る指示には一意の requestId を付け、同じ requestId の答えだけをこの要求の答えにする。答えを timeoutMs（既定 15 秒）まで待ち、越えたら投げる。
   * server の答えは ok:false もそのまま返す。ok:true なら server-info の控えを新しい値に合わせる。
   */
  setMaxParallel(server: string, value: number | null, timeoutMs?: number): Promise<SetMaxParallelResult>;
  /**
   * name の名前を持つ messenger peer（master-cap の session）へ text を pull で送る（受け手には未読の知らせが出て、本文は check_messages で読む。push は本文の長さに上限があるので使わない）。
   * peer が見つからない・送れない時は ok:false と理由を返す（投げない）。bantou protocol の message ではない。
   */
  notifyPeer(name: string, text: string, opts?: { mark?: PeerMark }): Promise<{ ok: true; to: string } | { ok: false; reason: string }>;
  /** broker に protocol「bantou」で登録されている peer（server）の一覧。自分は除く。投げる事がある（未接続・列挙に非対応）。見るたびに、1.x の peer への移行の橋（bridgeLegacy）も走る。 */
  listServers(): Promise<ServerListEntry[]>;
  /**
   * 移行の 1 回の橋: protocol「bantou」の 1.x を宣言している peer に、update_server を 1 回だけ送る（返事は待たず log に書く）。2.x の peer には送らない。
   * 組の server の版が不明なら何もしない。投げない。
   */
  bridgeLegacy(): Promise<void>;
  /** 起床の直前に控える印（失敗は null）。 */
  peerMarkOf(name: string): Promise<PeerMark | null>;
  /**
   * name の名前の登録（全部。自分は除く）宛ての未確認の message を、確認（ack）せずに読む（/poll-messages と /get-buffered-messages）。
   * 止める直前に呼び、止めに失敗しても元の claude が check_messages で読めるようにする。上限（timeoutMs）・失敗は空を返す（投げない）。
   */
  takeUnread(name: string, timeoutMs?: number, only?: ReadonlySet<string>, where?: (p: LinkPeer) => boolean): Promise<TakenMessage[]>;
  /** name の名前の peer（自分は除く）が broker に登録されているか。未接続・列挙に非対応・失敗は null（投げない）。 */
  hasPeer(name: string): Promise<boolean | null>;
  close(): Promise<void>;
}

/** server ごとの同時実行数の読み（protocol 2.4.0。listMaxParallel の 1 行）。 */
export interface ServerMaxParallelEntry {
  name: string;
  /** broker に protocol「bantou」で登録されているか。 */
  connected: boolean;
  /** server-info の答えに maxParallel が在る（2.4.0 以後の server）。答えが無い・古い server は false。 */
  supported: boolean;
  /** server-info の答えで控えた npm bantou の版（未取得は null）。 */
  version: string | null;
  /** 未対応・未取得は null。 */
  maxParallel: MaxParallelState | null;
}

/** listMaxParallel の答え。brokerError = broker に一覧を聞けなかった時の訳（この時どの行も connected は判断できず false）。聞けた時は null。 */
export interface ServerMaxParallelList {
  brokerError: string | null;
  servers: ServerMaxParallelEntry[];
}

/** max-parallel の結果（server の答え）。ok:false は server が断った（error は server の文のまま、maxParallel は変わらない状態）。 */
export type SetMaxParallelResult = { server: string; maxParallel: MaxParallelState } & ({ ok: true } | { ok: false; error: string });

/** 2.5.0: server の能力の読み。known = 能力の通知が在る / unsupported = 答えは在るが選択を送れない（能力の通知が無い、または通知は在るがこの Center では読めない = unreadable）/ unknown = 今は不明（切れた・答えが無い）。版の番号では判断しない。 */
export interface ServerCapabilityEntry {
  name: string;
  connected: boolean;
  state: "known" | "unsupported" | "unknown";
  version: string | null;
  capabilities: WorkerCapabilities | null;
  /** state = unsupported の時だけ: 通知は在るが読めない。 */
  unreadable?: true;
}
export interface ServerCapabilityList {
  brokerError: string | null;
  servers: ServerCapabilityEntry[];
}

/** 同時実行数の範囲（protocol 2.4.0）。 */
export const MAX_PARALLEL_MIN = 1;
export const MAX_PARALLEL_MAX = 32;
/** max-parallel の答えを待つ上限。 */
export const MAX_PARALLEL_REPLY_TIMEOUT_MS = 15_000;
/** 読む口で server-info の答えを待つ上限。 */
export const SERVER_INFO_TIMEOUT_MS = 5_000;

/** version 不一致時に messenger が text 先頭へ付ける警告行（JSON を壊すので除く）。 */
const WARNING_LINE = /^\[agent-messenger warning\][^\n]*\n?/;

/** text 先頭の messenger 警告行を取り除く。 */
export function stripWarning(text: string): string {
  let t = text;
  while (WARNING_LINE.test(t)) t = t.replace(WARNING_LINE, "");
  return t;
}

/**
 * brokerUrl（config）を指した時の client の option。env の host を外し・discovery を切り、その URL だけを broker にする。
 * brokerUrl が無ければ空（普通の解決: env → config → UDP 発見 → ローカル fallback）。
 */
export function brokerOptions(brokerUrl: string | undefined, env: NodeJS.ProcessEnv = process.env): { brokers?: string[]; config?: ClientConfig } {
  if (brokerUrl === undefined) return {};
  return { brokers: [brokerUrl], config: { ...loadMessengerConfig(env), host: "", discoveryEnabled: false } };
}

/** 実 client を作る。名前は center の名前（bantou-center-<key>）。brokerUrl があればそれに繋ぐ。無ければ普通の解決で broker につなぐ。 */
export function createClient(name: string, log: Logger, brokerUrl?: string): LinkClient {
  return createMessengerClient({
    name,
    summary: `center ${hostname()}`,
    autoStartBroker: false,
    log: (m) => log(`messenger: ${m}`),
    ...brokerOptions(brokerUrl),
  }) as unknown as LinkClient;
}

/** 繋ぎ直す間隔。 */
export const CONNECT_RETRY_MS = 30_000;

/** 同じ名前が既に在って登録できない error か（この時だけ起動しない。他の失敗は繋ぎ直す）。 */
export function isNameConflict(e: unknown): boolean {
  return /already taken|name.*(already|in use|exists)|already (registered|in use)/i.test(e instanceof Error ? e.message : String(e));
}

/** 印が無ければ全部。あれば、印の時点にいなかった peer で、登録が印の since 以後の物だけ（registered_at の無い peer は id だけで見る）。 */
function isNewerPeer(p: { id: string; registered_at?: string }, mark?: PeerMark): boolean {
  if (!mark) return true;
  if (mark.exclude.has(p.id)) return false;
  return mark.since === undefined || p.registered_at === undefined || p.registered_at >= mark.since;
}

/** broker が名前の重複で送信を断った error か（実物の文 `Name "<to>" is ambiguous`）。 */
export function isAmbiguous(e: unknown): boolean {
  return /Name ".*" is ambiguous/.test(e instanceof Error ? e.message : String(e));
}

/** 登録の新しい順（registered_at の降順。無い peer は後ろ）。 */
function byNewestRegistration(a: { registered_at?: string }, b: { registered_at?: string }): number {
  return (b.registered_at ?? "").localeCompare(a.registered_at ?? "");
}

/**
 * 同じ名前の peer（hits）から送り先を 1 つ選ぶ。0 件は undefined、1 件はそれ。
 * 複数で hostname が全部同じなら、registered_at（無ければ last_seen）の一番新しい物（選んだ事を log に残す）。
 * hostname が違う物が混ざるなら選ばずに投げる。
 */
export function pickPeer<P extends LinkPeer>(name: string, hits: P[], log: Logger): P | undefined {
  if (hits.length === 0) return undefined;
  if (hits.length === 1) return hits[0];
  const hosts = [...new Set(hits.map((p) => p.hostname ?? "(不明)"))];
  if (hosts.length > 1) throw new Error(`同じ名前の server "${name}" が別の host に複数在る（送り先を選べない）: host=${hosts.join(", ")}`);
  const stamp = (p: LinkPeer): string => p.registered_at ?? p.last_seen ?? "";
  const sorted = [...hits].sort((a, b) => stamp(b).localeCompare(stamp(a)));
  log(`送り先の peer が複数: name=${name} ${sorted.map((p) => p.id).join(",")} -> ${sorted[0].id}（最新の登録）`);
  return sorted[0];
}

/** 移行の橋の meta（1.x の server が受ける protocol の版）。 */
export const LEGACY_BRIDGE_META: LinkMeta = { protocol: "bantou", version: "1.8.1" };

/** 移行の橋が 1.x の server へ送る固定の形。 */
export function legacyUpdateBody(version: string): string {
  return JSON.stringify({ bantou: 1, type: "update_server", version });
}

/** peer が宣言している protocol「bantou」の版が 1.x か。 */
function isLegacyPeer(p: LinkPeer): boolean {
  const v = p.protocols?.find((d) => d.name === MESSENGER_PROTOCOL.protocol)?.version;
  return typeof v === "string" && /^1\./.test(v);
}

/** 1.x の server の返事（update_result / error）を log 用に 1 行へ。それ以外は undefined。値は型・状態・版・code だけで、本文は載せない。 */
function describeLegacyReply(text: string): string | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const s = (x: unknown): string => (typeof x === "string" ? x.slice(0, 40) : "-");
  if (o.type === "update_result") return `update_result ok=${String(o.ok === true)} state=${s(o.state)} from=${s(o.from)} to=${s(o.to)}`;
  if (o.type === "error") return `error code=${s(o.code)}`;
  return undefined;
}

export function createServerLink(opts: {
  /** center の名前（bantou-center-<key>）。 */
  name: string;
  log: Logger;
  clientFactory?: (name: string) => LinkClient;
  /** 組の server の版（x.y.z）。移行の橋が 1.x の server へ指示する版。省略すると橋は送らない。 */
  bridgeVersion?: string;
  /** broker への直接の POST（省略時は実 broker。テスト用に差し替える）。 */
  brokerPost?: BrokerPost;
  /** config の brokerUrl（在れば discovery を使わずそれに繋ぐ）。clientFactory が無い時だけ効く。 */
  brokerUrl?: string;
  /** 繋ぎ直す間隔（既定 30 秒。テスト用）。 */
  retryMs?: number;
}): ServerLink {
  const { log, name } = opts;
  const retryMs = opts.retryMs ?? CONNECT_RETRY_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const clientFactory = opts.clientFactory ?? ((n: string): LinkClient => createClient(n, log, opts.brokerUrl));
  let client: LinkClient | null = null;
  let unsubscribe: (() => void) | null = null;
  let closed = false;
  const versions = new Map<string, string>();
  const infos = new Map<string, KnownServerInfo>();
  const infoWaiters = new Map<string, Set<() => void>>();
  /** server-info の答えを受けた回数（freshServerInfo が「問い合わせの後の答えか」を見分ける）。 */
  const infoSeq = new Map<string, number>();
  /** 答えが無い・切れた server の控えから能力を捨てる（古い能力で起動の照合をさせない）。他の項目（版・maxParallel）は残す。 */
  const dropCapabilities = (server: string): void => {
    const cur = infos.get(server);
    if (cur?.workerCapabilities !== undefined || cur?.capabilitiesUnreadable) {
      const { workerCapabilities: _drop, capabilitiesUnreadable: _unreadable, ...rest } = cur;
      infos.set(server, rest);
    }
  };
  /** max-parallel の答えを待つ物。key は `<server>\0<requestId>`。 */
  const mpWaiters = new Map<string, Set<(r: SetMaxParallelResult) => void>>();
  const mpKey = (server: string, requestId: string): string => `${server}\0${requestId}`;
  /** waiters[key] に fn を足し、timeoutMs で外す。fn が呼ばれたら resolve。時間切れは undefined。 */
  const waitFor = <T>(map: Map<string, Set<(v: T) => void>>, key: string, timeoutMs: number): { promise: Promise<T | undefined>; cancel: () => void } => {
    let fn!: (v: T) => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const promise = new Promise<T | undefined>((resolve) => {
      const drop = (): void => {
        const set = map.get(key);
        set?.delete(fn);
        if (set?.size === 0) map.delete(key);
      };
      fn = (v: T) => {
        clearTimeout(timer);
        drop();
        resolve(v);
      };
      timer = setTimeout(() => {
        drop();
        resolve(undefined);
      }, timeoutMs);
    });
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(fn);
    return { promise, cancel: () => fn(undefined as T) };
  };
  /** broker に protocol「bantou」で居る peer の名前。聞けない時は error に訳。 */
  const connectedNames = async (): Promise<{ names: Set<string>; error: null } | { names: null; error: string }> => {
    try {
      const c = clientOrThrow();
      if (!c.listPeers) return { names: null, error: "broker が peer の列挙に対応していない" };
      const own = c.peer?.id ?? null;
      return { names: new Set((await c.listPeers("all", { protocol: MESSENGER_PROTOCOL.protocol })).filter((p) => p.id !== own).map((p) => p.name)), error: null };
    } catch (e) {
      return { names: null, error: e instanceof Error ? e.message : String(e) };
    }
  };
  /** server-info を送って答えを待つ。fresh でなければ控えが在ればそれ。送れない・時間切れは控え（無ければ undefined）。 */
  const infoOf = async (server: string, timeoutMs: number, fresh = false): Promise<KnownServerInfo | undefined> => {
    const have = infos.get(server);
    if (have && !fresh) return have;
    const w = waitFor<void>(infoWaiters as Map<string, Set<(v: void) => void>>, server, timeoutMs);
    try {
      await sendTo(server, { protocol: "bantou", callType: "status", order: "server-info" });
    } catch (e) {
      log(`server-info: 送れない to=${server} ${e instanceof Error ? e.message : String(e)}`);
      w.cancel();
      return infos.get(server);
    }
    await w.promise;
    return infos.get(server);
  };
  /** 橋を送った peer の id（center の起動中は覚える。1 つの peer に 1 回だけ）。 */
  const bridged = new Set<string>();
  const bridgedNames = new Set<string>();

  let brokerUrlCache: string | undefined;
  const post: BrokerPost =
    opts.brokerPost ??
    (async (path, body, ms) => {
      const cfg = opts.brokerUrl !== undefined ? { ...loadMessengerConfig(process.env), host: "", discoveryEnabled: false } : loadMessengerConfig(process.env);
      const bc = createBrokerClient(cfg.token);
      if (!brokerUrlCache) brokerUrlCache = opts.brokerUrl ?? (await resolveBroker(cfg, bc, () => {}, undefined)).url;
      bc.setUrl(brokerUrlCache);
      return bc.post(path as "/poll-messages", body as { id: string }, { timeoutMs: ms });
    });

  let centerInfoRequested: ((from: string) => void) | undefined;

  const body = (b: LaunchMessage | StopMessage | AnswerMessage | ApproveMessage | RejectMessage | ServerInfoMessage | CenterInfoMessage | MaxParallelMessage): string => JSON.stringify(b);

  const clientOrThrow = (): LinkClient => {
    if (closed) throw new Error("center 終了");
    if (!client) throw new Error("messenger に接続していない");
    return client;
  };

  /**
   * 送り先の名前を、broker の表の peer の id に解決する（protocol では絞らない。起動の直後で protocol をまだ名乗っていない新しい登録も含める。自分は除く）。
   * 0 件・列挙に非対応・列挙の失敗は undefined（名前のまま送る）。同じ host の同名は最新の登録、別の host が混ざると投げる。
   */
  const resolveServer = async (c: LinkClient, server: string): Promise<string | undefined> => {
    if (!c.listPeers) return undefined;
    let peers: LinkPeer[];
    try {
      peers = await c.listPeers("all");
    } catch (e) {
      log(`送り先の解決: 一覧を取れない（名前のまま送る） name=${server} ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
    const own = c.peer?.id ?? null;
    const hits = peers.filter((p) => p.name === server && p.id !== own);
    return pickPeer(server, hits, log)?.id;
  };

  const sendTo = async (server: string, message: Parameters<typeof body>[0]): Promise<void> => {
    const c = clientOrThrow();
    const text = body(message);
    const meta = { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version };
    const to = (await resolveServer(c, server)) ?? server;
    try {
      await c.send(to, text, "pull", meta);
    } catch (e) {
      // 解決と送信の間に同名の登録が入れ替わった時は、解決をやり直して id で 1 回だけ送り直す
      if (!isAmbiguous(e)) throw e;
      const again = await resolveServer(c, server);
      if (again === undefined) throw e;
      log(`送り先の名前が重複（解決をやり直して送り直す）: name=${server} -> ${again}`);
      // 送り直しの失敗は、送り直しの error を投げる（not found なら呼び手の not found の扱いが効く）。元の ambiguous は cause に付ける
      await c.send(again, text, "pull", meta).catch((e2: unknown) => {
        const msg = e2 instanceof Error ? e2.message : String(e2);
        log(`送り直しの失敗: name=${server} -> ${again} ${msg}`);
        throw new Error(msg, { cause: e });
      });
      log(`指示送信: to=${server}（${again}） ${message.callType}/${message.order}`);
      return;
    }
    log(`指示送信: to=${server}${to !== server ? `（${to}）` : ""} ${message.callType}/${message.order}`);
  };

  /** 1.x の peer へ橋を送る（peers は listPeers の結果。自分は除いてある）。送る前に印を付ける（失敗しても再送しない）。 */
  const bridgeTo = async (c: LinkClient, peers: LinkPeer[]): Promise<void> => {
    const version = opts.bridgeVersion;
    if (version === undefined) return;
    for (const p of peers) {
      if (!isLegacyPeer(p) || bridged.has(p.id)) continue;
      bridged.add(p.id);
      bridgedNames.add(p.name);
      try {
        await c.send(p.id, legacyUpdateBody(version), "pull", LEGACY_BRIDGE_META);
        log(`移行の橋: update_server を送った to=${p.name} version=${version}`);
      } catch (e) {
        log(`移行の橋: 送れない to=${p.name} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  return {
    name,
    async bridgeLegacy() {
      try {
        const c = clientOrThrow();
        if (!c.listPeers || opts.bridgeVersion === undefined) return;
        const own = c.peer?.id ?? null;
        await bridgeTo(c, (await c.listPeers("all", { protocol: MESSENGER_PROTOCOL.protocol })).filter((p) => p.id !== own));
      } catch (e) {
        log(`移行の橋: 一覧を取れない ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    async connect() {
      if (client) return;
      const c = clientFactory(name);
      unsubscribe = c.onMessage((m) => {
        if (m.mode === "ping") return;
        const legacy = bridgedNames.has(m.from_name) ? describeLegacyReply(stripWarning(m.text)) : undefined;
        if (legacy) {
          log(`移行の橋: 返事 from=${m.from_name} ${legacy}`);
          return;
        }
        const text = stripWarning(m.text);
        const parsed = parseServerInfoReply(text);
        if (parsed) {
          // 知っている項目だけを控える。maxParallel は形が正しい時だけ（壊れていれば無い = 未対応と同じ）。能力は既知の key の写しだけ（知らない key を画面・照合へ持ち回らない）
          const { protocol, callType, order, version, maxParallel: rawMp, workerCapabilities: rawCaps } = parsed;
          const caps = readWorkerCapabilities(rawCaps);
          const unreadable = rawCaps !== undefined && caps === undefined;
          const info: KnownServerInfo = {
            protocol, callType, order, version,
            ...(isMaxParallelState(rawMp) ? { maxParallel: rawMp } : {}),
            ...(caps !== undefined ? { workerCapabilities: caps } : {}),
            ...(unreadable ? { capabilitiesUnreadable: true as const } : {}),
          };
          if (unreadable) log(`server-info: ${m.from_name} の能力の通知を読めない（この Center の知らない版か、形が違う。選択は送らない）`);
          if (rawMp !== undefined && !info.maxParallel) log(`server-info: ${m.from_name} の maxParallel の形が正しくない（未対応として扱う）`);
          versions.set(m.from_name, info.version);
          infos.set(m.from_name, info);
          infoSeq.set(m.from_name, (infoSeq.get(m.from_name) ?? 0) + 1);
          log(`server-info: ${m.from_name} version=${info.version}${info.maxParallel ? ` maxParallel=${info.maxParallel.effective}` : ""}`);
          for (const w of [...(infoWaiters.get(m.from_name) ?? [])]) w();
          return;
        }
        const mp = parseMaxParallelReply(text);
        if (mp) {
          const r: SetMaxParallelResult = mp.ok ? { server: m.from_name, ok: true, maxParallel: mp.maxParallel } : { server: m.from_name, ok: false, error: mp.error, maxParallel: mp.maxParallel };
          // 控えを server の今の値に合わせる（ok:false の答えも変わらない状態を載せている）
          const cur = infos.get(m.from_name);
          if (cur) infos.set(m.from_name, { ...cur, maxParallel: mp.maxParallel });
          const waiting = [...(mpWaiters.get(mpKey(m.from_name, mp.requestId)) ?? [])];
          log(`max-parallel の答え: from=${m.from_name} requestId=${mp.requestId.slice(0, 64)} ok=${String(mp.ok)} effective=${mp.maxParallel.effective}${waiting.length === 0 ? "（待っている要求が無い: 控えだけ合わせる）" : ""}`);
          for (const w of waiting) w(r);
          return;
        }
        // server からの聞き直し（protocol 2.1.0）。答えるかは受け手（remotes: 控えに在る server だけ）が決める
        if (parseCenterInfoRequest(text)) {
          log(`center-info の聞き直し: from=${m.from_name}`);
          centerInfoRequested?.(m.from_name);
        }
      });
      try {
        await c.connect();
      } catch (e) {
        unsubscribe();
        unsubscribe = null;
        await c.close().catch(() => {});
        throw e;
      }
      client = c;
      log(`messenger 接続: name=${name} peer=${c.peer?.id ?? "?"}`);
    },
    async connectKeeping() {
      const attempt = async (): Promise<void> => {
        retryTimer = null;
        if (closed || client) return;
        try {
          await this.connect();
        } catch (e) {
          if (isNameConflict(e)) throw e;
          if (closed) return;
          log(`messenger に繋げない（${CONNECT_RETRY_MS / 1000} 秒後に繋ぎ直す。繋がるまで remote の送受信は出来ない）: ${e instanceof Error ? e.message : String(e)}`);
          retryTimer = setTimeout(() => void attempt().catch((err) => log(`messenger: 繋ぎ直しを止める: ${err instanceof Error ? err.message : String(err)}`)), retryMs);
          retryTimer.unref();
        }
      };
      await attempt();
    },
    launch: (server, i) => sendTo(server, { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": i.parentId, ...(i.model !== undefined ? { model: i.model } : {}), prompt: i.prompt, ws: i.ws, ...(i.center !== undefined ? { center: i.center } : {}), ...(i.schema !== undefined ? { schema: i.schema } : {}), ...(i.workerArgs !== undefined ? { workerArgs: i.workerArgs } : {}), ...(i.agentSelection !== undefined ? { agentSelection: i.agentSelection } : {}) }),
    stop: (server, parentId) => sendTo(server, { protocol: "bantou", callType: "invoke", order: "stop", "parent-id": parentId }),
    reply: (server, i) =>
      i.order === "answer"
        ? sendTo(server, { protocol: "bantou", callType: "reply", order: "answer", "session-id": i.sessionId, content: i.content ?? "" })
        : sendTo(server, { protocol: "bantou", callType: "reply", order: i.order, "session-id": i.sessionId }),
    requestServerInfo: (server) => sendTo(server, { protocol: "bantou", callType: "status", order: "server-info" }),
    connected: () => client !== null && !closed,
    sendCenterInfo: (server, center) => sendTo(server, { protocol: "bantou", callType: "status", order: "center-info", center }),
    onCenterInfoRequest(fn) {
      centerInfoRequested = fn;
    },
    serverVersionOf: (server) => versions.get(server),
    serverInfoOf: (server) => infos.get(server),
    async freshServerInfo(server, timeoutMs = SERVER_INFO_TIMEOUT_MS) {
      const before = infoSeq.get(server) ?? 0;
      const w = waitFor<void>(infoWaiters as Map<string, Set<(v: void) => void>>, server, timeoutMs);
      try {
        await sendTo(server, { protocol: "bantou", callType: "status", order: "server-info" });
      } catch (e) {
        log(`server-info: 送れない to=${server} ${e instanceof Error ? e.message : String(e)}`);
        w.cancel();
        dropCapabilities(server);
        return undefined;
      }
      await w.promise;
      // この問い合わせの後に答えが来ていなければ、控えは古い: 使わない
      if ((infoSeq.get(server) ?? 0) === before) {
        dropCapabilities(server);
        return undefined;
      }
      return infos.get(server);
    },
    async listCapabilities(timeoutMs = SERVER_INFO_TIMEOUT_MS) {
      const live = await connectedNames();
      const names = [...new Set([...(live.names ?? []), ...infos.keys()])].sort();
      const brokerError = live.error === null ? null : `broker に聞けない: ${live.error}`;
      const servers = await Promise.all(
        names.map(async (n): Promise<ServerCapabilityEntry> => {
          const connected = live.names?.has(n) ?? false;
          const info = connected ? await this.freshServerInfo(n, timeoutMs) : (dropCapabilities(n), undefined);
          if (!info) return { name: n, connected, state: "unknown", version: null, capabilities: null };
          const caps = info.workerCapabilities;
          return caps !== undefined
            ? { name: n, connected, state: "known", version: info.version, capabilities: caps }
            : { name: n, connected, state: "unsupported", version: info.version, capabilities: null, ...(info.capabilitiesUnreadable ? { unreadable: true as const } : {}) };
        }),
      );
      return { brokerError, servers };
    },
    async listMaxParallel(timeoutMs = SERVER_INFO_TIMEOUT_MS) {
      const live = await connectedNames();
      const names = [...new Set([...(live.names ?? []), ...infos.keys()])].sort();
      const brokerError = live.error === null ? null : `broker に聞けない: ${live.error}`;
      const servers = await Promise.all(
        names.map(async (n): Promise<ServerMaxParallelEntry> => {
          const connected = live.names?.has(n) ?? false;
          // つながっている server には毎回聞き直す（控えは古いかもしれない）。答えが無ければ控え
          const info = connected ? await infoOf(n, timeoutMs, true) : infos.get(n);
          const mp = info?.maxParallel ?? null;
          return { name: n, connected, supported: mp !== null, version: info?.version ?? null, maxParallel: mp };
        }),
      );
      return { brokerError, servers };
    },
    async setMaxParallel(server, value, timeoutMs = MAX_PARALLEL_REPLY_TIMEOUT_MS) {
      if (value !== null && !(Number.isInteger(value) && value >= MAX_PARALLEL_MIN && value <= MAX_PARALLEL_MAX)) {
        throw new Error(`同時実行数は ${MAX_PARALLEL_MIN}〜${MAX_PARALLEL_MAX} の整数か null（既定に戻す）: ${String(value)}`);
      }
      const live = await connectedNames();
      if (live.error !== null) throw new Error(`broker に聞けない: ${live.error}（server "${server}" につながっているか分からないので同時実行数を変えない）`);
      if (!live.names.has(server)) throw new Error(`server "${server}" につながっていない（broker に居ない）ので同時実行数を変えられない`);
      // 控えに maxParallel が無い（古い server と見えた）時は、その後に上がり直したかもしれないので取り直す
      const infoTimeout = Math.min(timeoutMs, SERVER_INFO_TIMEOUT_MS);
      const cached = infos.get(server);
      const info = cached?.maxParallel ? cached : await infoOf(server, infoTimeout, true);
      if (!info) throw new Error(`server "${server}" から server-info の答えが無い（同時実行数を変えられるか分からないので送らない）`);
      if (!info.maxParallel) throw new Error(`server "${server}"（版 ${info.version}）は同時実行数の変更に対応していない（protocol 2.4.0 以後の server が要る）`);
      const requestId = randomUUID();
      const w = waitFor<SetMaxParallelResult>(mpWaiters, mpKey(server, requestId), timeoutMs);
      try {
        await sendTo(server, { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId, maxParallel: value });
      } catch (e) {
        w.cancel();
        throw e;
      }
      const r = await w.promise;
      if (!r) throw new Error(`server "${server}" から max-parallel の答えが ${Math.round(timeoutMs / 1000)} 秒の内に来ない（時間切れ）`);
      return r;
    },
    async listServers() {
      const c = clientOrThrow();
      if (!c.listPeers) throw new Error("broker が peer の列挙に対応していない");
      const own = c.peer?.id ?? null;
      const peers = (await c.listPeers("all", { protocol: MESSENGER_PROTOCOL.protocol })).filter((p) => p.id !== own);
      await bridgeTo(c, peers);
      return peers.map((p) => ({
        name: p.name,
        host: p.hostname ?? null,
        protocol: p.protocols?.find((d) => d.name === MESSENGER_PROTOCOL.protocol)?.version ?? null,
        last_seen: p.last_seen ?? null,
      }));
    },
    async peerMarkOf(peerName) {
      try {
        const c = clientOrThrow();
        if (!c.listPeers) return null;
        const own = c.peer?.id ?? null;
        const all = (await c.listPeers("all")).filter((p) => p.id !== own);
        const since = all.map((p) => p.registered_at ?? "").sort().pop();
        return { exclude: new Set(all.filter((p) => p.name === peerName).map((p) => p.id)), ...(since ? { since } : {}) };
      } catch {
        return null;
      }
    },
    async takeUnread(peerName, timeoutMs = 1_500, only, where) {
      const work = (async (): Promise<TakenMessage[]> => {
        const c = clientOrThrow();
        if (!c.listPeers) return [];
        const own = c.peer?.id ?? null;
        const ids = (await c.listPeers("all")).filter((p) => p.name === peerName && p.id !== own && (!only || only.has(p.id)) && (!where || where(p))).map((p) => p.id);
        // 鍵（id・送り手の id・時刻・本文）で見る（broker が起き直すと id を振り直す。同じ id の別の message を除かない）
        const seen = new Map<string, TakenMessage>();
        for (const id of ids) {
          for (const route of ["/poll-messages", "/get-buffered-messages"]) {
            const r = (await post(route, { id }, timeoutMs)) as { messages?: { id: number; from_id?: string; from_name: string; text: string; mode?: string; sent_at?: string }[] } | undefined;
            for (const m of r?.messages ?? []) {
              if (m.mode === "ping") continue;
              const k = messageKey(m);
              if (!seen.has(k)) seen.set(k, { id: m.id, from_name: m.from_name, text: m.text, ...(m.from_id ? { from_id: m.from_id } : {}), ...(m.sent_at ? { sent_at: m.sent_at } : {}) });
            }
          }
        }
        return [...seen.values()];
      })();
      let t: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([work, new Promise<TakenMessage[]>((_, rej) => (t = setTimeout(() => rej(new Error("時間切れ")), timeoutMs)))]);
      } catch (e) {
        log(`未読の引き取りに失敗（停止は進める）: name=${peerName} ${e instanceof Error ? e.message : String(e)}`);
        work.catch(() => {});
        return [];
      } finally {
        clearTimeout(t);
      }
    },
    async hasPeer(peerName) {
      try {
        const c = clientOrThrow();
        if (!c.listPeers) return null;
        const own = c.peer?.id ?? null;
        return (await c.listPeers("all")).some((p) => p.name === peerName && p.id !== own);
      } catch {
        return null;
      }
    },
    async notifyPeer(peerName, text, o) {
      let c: LinkClient;
      try {
        c = clientOrThrow();
      } catch (e) {
        return { ok: false, reason: `messenger に接続できない: ${(e as Error).message}` };
      }
      if (!c.listPeers) return { ok: false, reason: "broker が peer の列挙に対応していない" };
      try {
        const own = c.peer?.id ?? null;
        const hits = (await c.listPeers("all")).filter((p) => p.name === peerName && p.id !== own && isNewerPeer(p, o?.mark));
        if (hits.length === 0) return { ok: false, reason: `messenger に peer ${peerName} がいない（session が agent-messenger につながっていない${o?.mark?.exclude.size ? `。起床前からの古い登録 ${o.mark.exclude.size} 件は除外` : ""}）` };
        // session の再起動直後は、止まった client の古い登録が heartbeat 失効（60 秒）まで残り同名が並ぶ。最後に登録した peer を選ぶ
        hits.sort(byNewestRegistration);
        if (hits.length > 1) log(`通知先の peer が複数: name=${peerName} ${hits.map((p) => p.id).join(",")} -> ${hits[0].id}（最新の登録）`);
        await c.send(hits[0].id, text, "pull");
        return { ok: true, to: hits[0].id };
      } catch (e) {
        return { ok: false, reason: `送信失敗: ${e instanceof Error ? e.message : String(e)}` };
      }
    },
    async close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      unsubscribe?.();
      unsubscribe = null;
      const c = client;
      client = null;
      if (c) await c.close().catch(() => {});
    },
  };
}
