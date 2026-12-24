import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { isValidModelId, isValidPluginId, MODEL_PATTERN } from "@agent-hand/bantou-protocol";
import type { AgentSelection, CenterEndpoint, SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { describeEndpoint, sameEndpoint } from "./center-endpoint.js";
import type { Logger } from "./log.js";
import { NO_BROKER_TEXT, type LaunchInput, type ServerLink } from "./server-link.js";
import { createLoadGate } from "./load-gate.js";
import type { JsonListStore } from "./store.js";
import { capSessionName } from "./session-name.js";
import { serverAllowed } from "./project-settings.js";
import { brief, readRemoteAgents, type RemoteAgentRecord, type RemoteAgentRef } from "./remote-agent-record.js";
import { hasSelection, judgeSelection, negotiateSelection, RemoteAgentRefusal, selectionIn, type AdoptedCatalog, type RemoteAgentRefusalKind } from "./remote-agents.js";
import type { CenterMemoryEvents } from "./memory-events.js";

/** 送る間に選択が替わった（始めから照らし直す）。 */
class Reselect extends Error {}
const MAX_RESELECT = 4;
import type { WorkerTracker } from "./worker-ws.js";

/** remote の呼び出し元（master-cap の session 名）を運ぶ HTTP header。 */
export const OWNER_HEADER = "x-bantou-session";
/** header の代わりに URL query で渡す時の名前。 */
export const OWNER_QUERY = "session";

export const OWNER_PATTERN = /^[A-Za-z0-9_-]+$/;
/** remote_wait の既定・上限（秒）。 */
export const WAIT_DEFAULT_SEC = 600;
export const WAIT_MAX_SEC = 1800;
/**
 * 集計の変化（running の件数）を見直す間隔（ms）。ws が切れて 15 秒・最後の書き込みから 60 秒が過ぎて「止まっている」へ変わる時は、書き込みの event が無い。
 * center の address の変化（`center` の候補）も、この見直しに相乗りで見る（別の間隔は持たない）。
 */
export const SUMMARY_CHECK_MS = 5_000;

/** running = ws がつながっている・切れて 15 秒以内・最後の書き込みから 60 秒以内 / stopped = 止まっている。 */
export type RemoteState = "running" | "stopped";

/** session の集計に載せる 1 件（v2 では center が作らない。desktop の型を保つために残す）。 */
export interface RemoteIssue {
  server: string;
  remoteId: string;
  lastOkAt?: string | null;
  at?: string;
}
export interface RemoteStopIssue {
  server: string;
  remoteId: string;
  kind: "failed" | "no_result";
  at: string;
  taskId?: string;
  detail?: string;
}

/**
 * session ごとの remote の集計（session_list の `remote`）。running = ws が動いている cap の数。
 * waitingReply は常に 0（server からの質問は cap の名前に直接届き、center は受けない）。unreachable / lost / stopped は v2 の center は作らない。
 */
export interface RemoteSummary {
  running: number;
  waitingReply: number;
  unreachable?: RemoteIssue[];
  lost?: RemoteIssue[];
  stopped?: RemoteStopIssue[];
}

/** URL の host（log 用。query の token は出さない）。読めなければ "?"。 */
function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "?";
  }
}

/** 控えの remote_id: parent-id（cap の名前）と server の名前の組 `<parent-id>@<server>`（session × server の 1 件で一意）。 */
export const remoteIdOf = (parentId: string, server: string): string => `${parentId}@${server}`;

/**
 * center が保持する控え。session × server ごとに 1 件。remote_id = `<parent-id>@<server>`（parent-id = cap の名前 = capSessionName(session)）。
 * メモリ + 状態ファイル。消すのは remote_stop だけ（再起動では消えない）。state と最後の書き込みの時刻は ws から出す（保存しない）。
 */
export interface RemoteRecord {
  remote_id: string;
  session: string;
  /** server の agent-messenger の名前（launch の宛先そのまま）。 */
  server: string;
  serverName: string;
  /** 最後の launch で渡したモデル。 */
  model?: string;
  /** 最後の launch に付けた選択（2.5.0 の agentSelection）のエージェントとモデルの id。選択を付けない launch では無い。 */
  pluginId?: string;
  modelId?: string;
  /** 最後の launch が version 2 の選択だった時の、その launch の requestId（2.6.1）。server の断り（failed の report の request-id）と cap が突き合わせる。version 1・選択なしの launch では無い。 */
  requestId?: string;
  /** 登録の id で指されて名前に直した launch の、その id（最後の 1 つ）。server が起動し直して id が替わった後も、その id で指されればこの控えを引く。一覧には出さない。 */
  launchedAs?: string;
  createdAt: string;
}

/** remote_list が返す 1 件。desktop の画面に出す項目名は旧 1.x のまま。 */
export type RemoteView = Omit<RemoteRecord, "launchedAs"> & {
  state: RemoteState;
  /** 止まっている（state=stopped）時だけ。ws の最後の書き込みの時刻（ISO）。 */
  finishedAt?: string;
  owners: string[];
  server_label: string;
};

const serverArg = z.string().min(1).describe("server の agent-messenger の名前（そのまま send の宛先になる）");

const noNul = (v: string): boolean => !v.includes("\0");
const noNulMsg = { message: "NUL 文字を含められない" };

/** remote_send の入力（remote_create も同じ）。 */
export const remoteSendSchema = {
  server: serverArg,
  model: z.string().regex(MODEL_PATTERN, "英数字と . _ [ ] - のみ（先頭は - 不可）").optional().describe("worker のモデル。省略すると launch に model を入れない（server は --model を付けない）"),
  prompt: z.string().min(1).refine(noNul, noNulMsg).describe("worker にさせる作業"),
};

/** remote_stop の入力。 */
export const remoteStopSchema = { server: serverArg };

/** worker_reply の入力（desktop の center_call と /mcp/session で共通）。 */
export const workerReplySchema = {
  server: serverArg,
  session_id: z.string().min(1).refine(noNul, noNulMsg).describe("返答先の worker の session-id（server から cap に届いた質問に付いている）"),
  order: z.enum(["answer", "approve", "reject"]).describe("answer = 質問への回答（content）/ approve = 承認 / reject = 却下"),
  content: z.string().refine(noNul, noNulMsg).optional().describe("answer の本文（approve / reject では使わない）"),
};

export const remoteWaitSchema = {
  remote_id: z.string().min(1).refine(noNul, noNulMsg).optional().describe("待つ cap（`<parent-id>@<server>`）。省略時は owner（session）の cap のどれか（最初に止まったもの）"),
  server: serverArg.optional().describe("cap のある server（絞り込み）"),
  timeout_sec: z.number().int().min(1).max(WAIT_MAX_SEC).optional().describe(`待つ秒数。既定 ${WAIT_DEFAULT_SEC}、上限 ${WAIT_MAX_SEC}。超えたら state=running のまま返す`),
};

/** 互換: remote_create の入力は remote_send と同じ。 */
export const remoteCreateSchema = remoteSendSchema;

export interface RemoteSendInput {
  owner: string;
  server: string;
  model?: string;
  prompt: string;
}

/** 返り値は送った事だけ（worker の結果・状態は ws から見る）。 */
export interface RemoteSendResult {
  remote_id: string;
  server: string;
  model?: string;
  /** version 2 の選択で送った launch の requestId（2.6.1）。server の断り（failed の report の request-id）と突き合わせる。version 1・選択なしの launch では無い。 */
  requestId?: string;
  sent: true;
}

export interface RemoteStopResult {
  remote_id: string;
  server: string;
  /** stop を送ったか。false = server の名前が、center が今つないでいる broker の表に居なくて送れなかった（控えは消した。worker は止めていない）。 */
  sent: boolean;
  /** center の控えを消したか（控えが無かった時は false）。 */
  forgotten: boolean;
  /** sent が false の時だけ。送れなかった訳と、今 登録されている server。 */
  note?: string;
}

/**
 * 宛先の名前が、center が今つないでいる broker の表に居ない、という送信の失敗か。
 * 一致させる文 `Peer "<宛先>" not found (no id or name matches)` は broker（@unagents/messenger-broker）の実物の文。broker の文が変わると、この判定は効かなくなり、今までどおり投げる。
 * server が止まっている時、broker から一時的に外れている時（server も worker も動いたまま）、server の名前が変わった時（機械の ID・name prefix が変わった、別の機械に入れ直した）に起きる。
 */
export function isPeerNotFound(e: unknown): boolean {
  return /Peer ".*" not found \(no id or name matches\)/.test(e instanceof Error ? e.message : String(e));
}

/** 選択を照らした相手が、送る前に居なくなった・同じ名前の別の登録に替わった時の文。 */
const replacedText = (server: string): string => `server「${server}」は、照らした後に相手が居なくなった（同じ名前の別の登録に替わったか、外れた）。照らしていない相手には送らない。もう一度送ってほしい`;

/**
 * broker が答えた上での送信の失敗か（宛先が居ない・名前の重複など）。messenger の client は、broker の答えの error を `Failed to send: <broker の文>` で投げる。
 * これに当たらない失敗（messenger に繋がっていない・接続の error）は、broker に届かなかった失敗。
 */
export function isBrokerAnswer(e: unknown): boolean {
  return /^Failed to send: /.test(e instanceof Error ? e.message : String(e));
}

export interface RemoteReplyInput {
  /** 呼び出し元 session（/mcp/session）。desktop の center_call（owner 無し）は省く = 使う server の範囲を見ない。 */
  owner?: string;
  server: string;
  session_id: string;
  order: "answer" | "approve" | "reject";
  content?: string;
}

export interface RemoteManager {
  /** 保存済みの控えを読み込む。remote_id が今の規約（`<parent-id>@<server>`）に合わない旧 1.x の控えは捨てる。 */
  restore(): Promise<void>;
  /** 控えと session の記録を読み終えるまで待つ（読み終えていれば待たない）。一覧を返す前に呼ぶ（空を「無い」と見せない）。 */
  whenLoaded(): Promise<void>;
  /** owner（session）の cap の名前を parent-id にして launch を送る。返り値は送った事だけ。 */
  send(input: RemoteSendInput): Promise<RemoteSendResult>;
  /** stop を送り、その cap の控えを消す。server の名前が broker の表に居なくて送れない時は、控えだけ消す（sent: false。worker は止めていない。控えも無ければ投げる）。 */
  stop(input: { owner: string; server: string }): Promise<RemoteStopResult>;
  /** reply（answer / approve / reject）を送る。 */
  reply(input: RemoteReplyInput): Promise<{ server: string; session_id: string; order: string; sent: true }>;
  /**
   * owner を渡すと、その session の cap だけ。省くと全件。
   * owner の session に servers の範囲があれば、範囲外の server の cap（その session 自身の物）は既定で除く。includeOutOfScope: true で含める。
   */
  list(filter?: { owner?: string; includeOutOfScope?: boolean }): RemoteView[];
  /** owner の session の servers の範囲と、その範囲外になっている自分の cap の件数。範囲の指定が無ければ servers は undefined。 */
  scopeOf(owner: string): { servers: string[] | undefined; out_of_scope: number };
  /** session の remote 集計。 */
  summary(session: string): RemoteSummary;
  /** 控えに在る server の名前（重複なし）。カタログの同期の宛先・照会の相手の範囲。 */
  servers(): string[];
  /**
   * session 名 name が remote の控えと衝突するか。衝突すれば理由、無ければ null。
   * create: parent-id（cap の名前）が capSessionName(name) の控えを別の session が持つ時。
   * rename（oldName = 改名元）: 改名元以外の session の控えで、session が name か parent-id が capSessionName(name) の物がある時。
   */
  conflictsWith(name: string, mode: "create" | "rename", oldName?: string): string | null;
  /** session の改名に合わせて控えを付け替える（session と、cap の名前を含む remote_id）。付け替えた件数を返す。 */
  renameSession(oldName: string, newName: string): Promise<number>;
  /**
   * cap の worker が止まる（ws が切れて 15 秒・終わった。旧い server は 60 秒無音）まで待って返す。remote_id・server 省略時は owner の cap のどれかが止まるまで。
   * timeout なら state=running のまま返す。
   */
  wait(input: { remote_id?: string; server?: string; owner?: string; timeoutSec?: number }): Promise<RemoteView>;
  /** 周期の確認を止める。 */
  close(): void;
}

export function createRemoteManager(opts: {
  link: ServerLink;
  store: JsonListStore<RemoteRecord>;
  log: Logger;
  tracker: WorkerTracker;
  /** launch の `ws`（center の ws の宛先 1 個。旧い server 向け）。決まらない（候補が 0 個: loopback で待ち受けていて publicHost も無い等）時は undefined。 */
  wsUrl: () => string | undefined;
  /**
   * center の居場所（launch の `center` と `center-info` の中身）。呼ぶたびに今の interface から集め直した物を返す。決まらない時・省略時は undefined（launch に入れず、center-info も送らない）。
   * 控えに在る server へ、起動時（restore の後）と、見直し（summaryCheckMs）で前に知らせた物から変わった時に center-info を送る。server からの聞き直しには、控えに在る server にだけ答える。
   */
  center?: () => CenterEndpoint | undefined;
  /** launch の `schema`（center の schema server の指し先）。決まらない時・省略時は undefined（launch に入れない）。 */
  schema?: () => SchemaDiscovery | undefined;
  /**
   * launch の `workerArgs`（center 共通の設定 workerArgs を引数に分けた物。protocol 2.3.0）。呼ぶたびに引くので、設定の更新は次の launch から効く。
   * 無い・空の時は undefined（launch に項目を載せない）。分けられない時は投げる（launch を送らない）。省略時は載せない。
   */
  workerArgs?: () => string[] | undefined;
  /**
   * その session に保存した、リモートで動かすエージェントとモデルの記録（2.5.0）。1 つでも在る時の launch は、server をまず登録の名前に直し（id で指されても、その名前の選択を使う）、直せなければ送らない。
   * その名前の選択が在れば、server-info を新しく聞いて照らし、使える時だけ agentSelection を付けて、答えた相手だけに送る（center 共通の workerArgs と model は付けない）。
   * 記録を読めない・照らせない・相手が入れ替わった・待つ間に選択か範囲が変わった時は 1 通も送らず RemoteAgentRefusal を投げる。1 つも無い session は今までの launch。
   */
  agentSelections?: (owner: string) => RemoteAgentRecord;
  /**
   * Center のカタログの今の採用の状態（2.6.0）。選択の plugin がここに採用されていれば、launch の選択を version 2（採用版・catalogRevision・requestId）で送る。
   * 相手の能力に version 2 が無い・採用が無効の時は 1 通も送らず RemoteAgentRefusal を投げる。採用の無い plugin と、省略時・undefined の時は今までの version 1。呼ぶたびに引く（送る直前の値）。
   */
  catalog?: () => AdoptedCatalog | undefined;
  /** version 2 の launch の requestId を作る。省略時は randomUUID。テスト用。 */
  newRequestId?: () => string;
  /** session が使ってよい server の指定（server の名前）。undefined = 全部。呼ぶたびに引くので、設定の更新はすぐ効く。 */
  serversOf?: (owner: string) => string[] | undefined;
  /** 外部記憶への書き込み（launch の送信・reply の送信）。省略時は何もしない。 */
  memoryEvents?: Pick<CenterMemoryEvents, "task" | "reply">;
  /** session の remote 集計（RemoteSummary）が変わった時に呼ぶ。desktop への SSE 通知に使う。 */
  onSummaryChange?: (session: string) => void;
  /** 現在時刻（ms）。テスト用。 */
  now?: () => number;
  /** session の記録を読み終えるまで待つ（SessionManager.whenLoaded。読み終える前は、選択・使う server の範囲が引けない）。 */
  ready?: () => Promise<void>;
  /** 集計の見直しの間隔（ms）。0 = 周期なし。既定 SUMMARY_CHECK_MS。 */
  summaryCheckMs?: number;
}): RemoteManager {
  const { link, store, log, tracker } = opts;
  const nowMs = opts.now ?? Date.now;
  const records: RemoteRecord[] = [];
  const waiters = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;

  /** 控えの file を読み終えるまでの門。読み終える前に届いた依頼で、空の一覧から file を書かない。 */
  const gate = createLoadGate("リモートの控え");
  /** 控えの file を読めなかった理由。在る間は、上書きしない。 */
  let unreadable: string | undefined;
  const loaded = async (): Promise<void> => {
    if (gate.loading) await gate.wait();
    await opts.ready?.();
  };

  const persist = (): Promise<void> => {
    emitSummaryChanges();
    if (unreadable !== undefined) {
      log(`remotes を保存しない（起動の時に読めなかった。file を直して center を起動し直す）: ${unreadable}`);
      return Promise.resolve();
    }
    return store.save(records).catch((e: unknown) => log(`remotes 保存失敗: ${e instanceof Error ? e.message : String(e)}`));
  };

  /** 控えの parent-id（cap の名前）。ws の書き込みはこの名前で届く。 */
  const parentOf = (r: RemoteRecord): string => capSessionName(r.session);
  const stateOf = (r: RemoteRecord): RemoteState => tracker.stateOf(parentOf(r));

  const viewOf = (r: RemoteRecord): RemoteView => {
    const state = stateOf(r);
    const last = tracker.lastAt(parentOf(r));
    const { launchedAs: _hidden, ...shown } = r;
    return {
      ...shown,
      state,
      ...(state === "stopped" && last !== undefined ? { finishedAt: new Date(last).toISOString() } : {}),
      owners: [r.session],
      server_label: r.server,
    };
  };

  const summarize = (session: string): RemoteSummary => ({ running: records.filter((r) => r.session === session && stateOf(r) === "running").length, waitingReply: 0 });

  /** 通知済みの集計（メモリのみ。session → running の件数）。 */
  const notified = new Map<string, number>();
  const emitSummaryChanges = (): void => {
    const sessions = new Set<string>(notified.keys());
    for (const r of records) sessions.add(r.session);
    for (const s of sessions) {
      const n = summarize(s).running;
      const prev = notified.get(s) ?? 0;
      if (n === 0) notified.delete(s);
      else notified.set(s, n);
      if (n !== prev) opts.onSummaryChange?.(s);
    }
  };

  const wake = (): void => {
    emitSummaryChanges();
    for (const w of [...waiters]) w();
  };
  tracker.onChange(() => wake());

  const inRange = (server: string, allowed: string[] | undefined): boolean => serverAllowed(allowed, { host: server });
  const notInServers = (what: string, allowed: string[], owner: string): string =>
    `この session の servers に無い: ${what}（session=${owner}, servers=[${allowed.join(", ")}]${allowed.length === 0 ? "。空 = どの server も使わない" : ""}）`;

  const checkOwner = (owner: string): void => {
    if (!OWNER_PATTERN.test(owner)) throw new Error("owner は英数字と _ - のみ");
  };
  const checkServer = (server: string): void => {
    if (server.length === 0 || server.includes("\0")) throw new Error("server が不正（空・NUL 文字は不可）");
  };
  const checkScope = (owner: string, server: string): void => {
    const allowed = opts.serversOf?.(owner);
    if (allowed !== undefined && !inRange(server, allowed)) throw new Error(notInServers(server, allowed, owner));
  };

  /** 最後に知らせた（知らせようとした）center。起動時の 1 回目の前は null。 */
  let announced: CenterEndpoint | undefined | null = null;
  /** 全部の送信が失敗して、次の見直しで送り直している間か（同じ log を見直しのたびに繰り返さない）。 */
  let resending = false;
  /**
   * 控えに在る server の全部へ center-info を送る。届かない server は log だけ（launch に center が載り、server も起動時・届かない時に聞き直す）。
   * 全部の送信が失敗し、broker に届かない失敗（messenger に繋がっていない・接続の error。繋がった後に broker が切れている等）が 1 つでも在れば、allFailed を呼ぶ（呼び出し側が announced を戻し、次の見直しで送り直す）。
   * broker が答えた上での失敗（宛先が居ない・名前の重複など）だけの時は、送り直しても変わらないので、log を出して送り直さない。
   */
  const announce = (center: CenterEndpoint, why: string, allFailed: () => void): void => {
    const servers = [...new Set(records.map((r) => r.server))];
    const quiet = resending;
    if (!quiet) log(`center-info を送る（${why}）: ${describeEndpoint(center)} 宛先 ${servers.length} 件`);
    void Promise.all(
      servers.map((server) =>
        link.sendCenterInfo(server, center).then(
          () => undefined,
          (e: unknown) => {
            const line = `center-info を送れない: to=${server} ${e instanceof Error ? e.message : String(e)}`;
            if (!quiet) log(line);
            return { e, line };
          },
        ),
      ),
    ).then((results) => {
      const failed = results.filter((r) => r !== undefined);
      const allFail = servers.length > 0 && failed.length === servers.length;
      const retry = allFail && failed.some((f) => !isBrokerAnswer(f.e));
      if (!quiet) {
        if (retry) log("center-info は 1 通も送れなかった（broker に届かない）。次の見直しで送り直す");
        else if (allFail) log("center-info は 1 通も送れなかった（broker は答えた: 宛先が居ない・名前の重複など）。送り直さない");
      } else if (!retry) {
        // 送り直しを終える回: 結果と、失敗した server を出す（送り直しの間は同じ log を繰り返していない）
        log(`center-info の送り直しを終えた（成功 ${servers.length - failed.length} / 失敗 ${failed.length}）: ${describeEndpoint(center)}`);
        for (const f of failed) log(f.line);
      }
      resending = retry;
      if (retry) allFailed();
    });
  };
  /** 見直しのたびに呼ぶ: 候補を集め直し、前に知らせた物と違えば知らせる。 */
  let waitingLink = false;
  const checkCenter = (): void => {
    if (opts.center === undefined) return;
    // messenger に繋がっていない間は送れない。知らせた事にせず、繋がった後の見直しで 1 回送る（起動時に broker に届かなかった時）
    if (!link.connected()) {
      if (!waitingLink) log("center-info は messenger に繋がってから送る（今は繋がっていない）");
      waitingLink = true;
      return;
    }
    waitingLink = false;
    const now = opts.center();
    if (announced !== null && sameEndpoint(announced, now)) {
      // 送り直しの途中で address が前に知らせた物へ戻った: 送り直す物が無くなった（次の変化の log を黙らせない）
      resending = false;
      return;
    }
    const prev = announced;
    const first = prev === null;
    announced = now;
    if (now === undefined) {
      resending = false;
      if (!first) log("center に届く address の候補が無くなった（center-info は送らない）");
      return;
    }
    // 全部の送信が失敗した時は announced を戻す（その間に別の値へ進んでいなければ）。次の見直しで、その時の候補を送り直す
    announce(now, first ? "起動時" : "address の変化", () => {
      if (announced === now) announced = prev;
    });
  };
  link.onCenterInfoRequest((from) => {
    const center = opts.center?.();
    if (center === undefined) return log(`center-info の聞き直しに答えない（候補が無い）: from=${from}`);
    if (!records.some((r) => r.server === from)) return log(`center-info の聞き直しに答えない（控えに無い server）: from=${from}`);
    void link.sendCenterInfo(from, center).catch((e: unknown) => log(`center-info を送れない: to=${from} ${e instanceof Error ? e.message : String(e)}`));
  });

  const find = (session: string, server: string): RemoteRecord | undefined => records.find((r) => r.session === session && r.server === server);
  /**
   * 控えを引く道具（remote_stop・worker_reply・remote_wait）の、渡された server を控えの server に直す。渡された文字のままの控えが在ればそれ（名前で指した時は今までと同じ）。
   * 無ければ、その id で指して起動した控え、次に broker の表（send と同じ link.targetOf）で登録の名前に直す。直せなければ渡された文字のまま。owner 省略 = 全部の session の控え。
   */
  const serverOfRecord = async (server: string, owner?: string): Promise<string> => {
    const own = records.filter((r) => owner === undefined || r.session === owner);
    if (own.some((r) => r.server === server)) return server;
    const launched = own.find((r) => r.launchedAs === server);
    if (launched) return launched.server;
    const at = await link.targetOf(server);
    return at.ok ? at.name : server;
  };

  /** launch ごとの控え用の id（外部記憶の task event の識別。protocol には出ない）。 */
  const newLaunchId = (): string => `l-${nowMs().toString(36)}-${randomBytes(3).toString("hex")}`;

  /**
   * 今 agent-messenger に登録されている server（名前と host）。名前が変わった server を host で探せるように、居ない宛先の error に添える。
   * owner の session に使う server の範囲（settings.servers）が在っても全件を出し、範囲外の行に印を付ける（新しい名前は範囲の外に在るので、絞ると見つけられない）。
   */
  const registeredNow = async (owner?: string): Promise<string> => {
    try {
      const now = await link.listServers();
      const allowed = owner !== undefined ? opts.serversOf?.(owner) : undefined;
      const row = (s: { name: string; host: string | null }): string =>
        `${s.name}（host=${s.host ?? "不明"}${inRange(s.name, allowed) ? "" : "。範囲外。利用者が設定で選び直すまで送れない"}）`;
      return now.length === 0 ? "今 登録されている server は無い" : `今 登録されている server: ${now.map(row).join(", ")}`;
    } catch (e) {
      return `今 登録されている server の一覧は取れなかった（${e instanceof Error ? e.message : String(e)}）`;
    }
  };
  /** 宛先の server が broker の表に居ない失敗を、手当ての案内つきの文にする。 */
  const goneMessage = async (server: string, owner?: string): Promise<string> =>
    `server「${server}」が、center が今つないでいる broker（agent-messenger）の表に居ない（server が止まっている、broker から一時的に外れている、名前が変わった、のどれか）。${await registeredNow(owner)}。` +
    "名前が変わっていた時は、新しい名前を server に指す。古い名前の控えは、古い名前を指した remote_stop で消せる。settings.servers に古い名前が在る時は、設定の「使う server」で選び直す";
  /** 宛先が居ない失敗だけ、案内つきの error に替えて投げ直す。他の失敗と、選択の照合の断り（理由の種類つき）はそのまま。 */
  const explainGone = async (server: string, e: unknown, owner?: string): Promise<never> => {
    if (e instanceof RemoteAgentRefusal || !isPeerNotFound(e)) throw e;
    throw new Error(await goneMessage(server, owner), { cause: e });
  };

  const manager: RemoteManager = {
    whenLoaded: loaded,

    async restore() {
      let dropped = 0;
      let rows: RemoteRecord[] = [];
      try {
        rows = await (store.loadStrict ? store.loadStrict() : store.load());
      } catch (e) {
        unreadable = e instanceof Error ? e.message : String(e);
        log(`remote の控えを読めない（この file には保存しない）: ${unreadable}`);
      }
      records.length = 0;
      for (const r of rows) {
        const ok =
          typeof r?.remote_id === "string" &&
          typeof r.session === "string" &&
          OWNER_PATTERN.test(r.session) &&
          typeof r.server === "string" &&
          r.server.length > 0 &&
          r.remote_id === remoteIdOf(capSessionName(r.session), r.server);
        if (!ok) {
          dropped++;
          continue;
        }
        records.push({
          remote_id: r.remote_id,
          session: r.session,
          server: r.server,
          serverName: r.server,
          ...(typeof r.model === "string" ? { model: r.model } : {}),
          ...(isValidPluginId(r.pluginId) && isValidModelId(r.modelId) ? { pluginId: r.pluginId, modelId: r.modelId, ...(typeof r.requestId === "string" && r.requestId !== "" ? { requestId: r.requestId } : {}) } : {}),
          ...(typeof r.launchedAs === "string" ? { launchedAs: r.launchedAs } : {}),
          createdAt: typeof r.createdAt === "string" ? r.createdAt : new Date(nowMs()).toISOString(),
        });
      }
      gate.open();
      log(`remote の控えを読込: ${records.length} 件${dropped > 0 ? `（旧 1.x の形式の ${dropped} 件は捨てた）` : ""}`);
      if (dropped > 0) await persist();
      const every = opts.summaryCheckMs ?? SUMMARY_CHECK_MS;
      // center の起動時の知らせ（控えに在る server へ）。以後は見直しのたびに address の変化を見る
      checkCenter();
      if (timer === undefined && every > 0) {
        timer = setInterval(() => {
          wake();
          checkCenter();
        }, every);
        timer.unref?.();
      }
    },

    async send(input) {
      checkOwner(input.owner);
      checkServer(input.server);
      if (gate.loading || opts.ready) await loaded();
      // 控えを残せない起動は送らない（center の起動し直しの後に、止める・結果を待つ相手が分からなくなる）
      if (unreadable !== undefined) throw new Error(`リモートの控えを読めていないので送らない（file を直して center を起動し直す）: ${unreadable}`);
      if (input.prompt.length === 0 || input.prompt.includes("\0")) throw new Error("prompt が不正（空・NUL 文字は不可）");
      const model = input.model;
      if (model !== undefined && !MODEL_PATTERN.test(model)) throw new Error("model が不正: 英数字と . _ [ ] - のみ（先頭は - 不可）");
      checkScope(input.owner, input.server);
      const ws = opts.wsUrl();
      if (ws === undefined) throw new Error("launch を送れない: center の ws の宛先が決まらない（center に届く address の候補が 0 個。loopback で待ち受けていて、別の機械から届く address が無い）");
      const parentId = capSessionName(input.owner);
      const stopped = (kind: RemoteAgentRefusalKind, message: string): RemoteAgentRefusal => {
        log(`remote launch を止めた: parent-id=${parentId} server=${brief(input.server)} reason=${kind}`);
        return new RemoteAgentRefusal(kind, message);
      };
      /** 選択を持たない道: broker に要求を出すのと同じ同期の区間で、選択が付いていないかを見直す（付いていれば始めから照らし直す）。 */
      const noNewSelection = (): void => {
        if (hasSelection(savedNow())) throw new Reselect();
      };
      const savedNow = (): RemoteAgentRecord => opts.agentSelections?.(input.owner) ?? readRemoteAgents(undefined);
      const pick = (name: string): RemoteAgentRef | undefined => {
        try {
          return selectionIn(savedNow(), name);
        } catch (e) {
          throw e instanceof RemoteAgentRefusal ? stopped(e.kind, e.text) : e;
        }
      };
      // launch を作る道は、全部ここで選択を引く。選択（読めない記録も）を 1 つも持たない session は、server を渡されたまま使う（今までと同じ）。
      // 1 つでも持つ session は、選択の在る名前で指された時の他は、先に登録の名前に直す（登録の id のまま引くと、選択を見落として黙って Claude が起動する）
      let server = input.server;
      let checked: { peerId: string; agentSelection: AgentSelection; requestId?: string } | undefined;
      let tries = 0;
      // 照らしている間・送る直前に選択が替わっていたら、新しい選択で始めから照らし直す（決まった回数まで。替わり続ける時は settings-changed で断る）
      for (;;) {
      server = input.server;
      checked = undefined;
      try {
      /** 名前に直した時に決まった相手（選択の無い server への launch も、名前から引き直さずにここへ送る）。 */
      let named: { peerId: string } | undefined;
      let picked: RemoteAgentRef | undefined;
      if (hasSelection(savedNow())) {
        picked = pick(server);
        if (picked === undefined) {
          const at = await link.targetOf(server);
          if (!at.ok) throw stopped("unreachable", at.absent ? await goneMessage(brief(server), input.owner) : `server「${brief(server)}」を登録の名前に直せない: ${at.why}。この session にはエージェントの選択が在り、この server の物か分からないので送らない`);
          // 待つ間に範囲が変わった・id の名前が範囲の外
          checkScope(input.owner, server);
          checkScope(input.owner, at.name);
          server = at.name;
          named = at;
          picked = pick(server);
        }
      }
      // 保存した選択が在る時: 起動の直前に server-info を新しく聞いて照らす（控え・表示の為の答えで済ませない）。照らせなければ送らない。送る先は、答えた相手の id だけ
      /** 待つ間に、選択（消した・替えた）か使う server の範囲が変わっていないか。 */
      const assertUnchanged = (): void => {
        const cur = pick(server);
        if (cur === undefined || cur.pluginId !== picked?.pluginId || cur.modelId !== picked.modelId || ![server, input.server].every((s) => inRange(s, opts.serversOf?.(input.owner)))) {
          throw stopped("settings-changed", `server「${server}」を照らしている間に、この session の設定（エージェントの選択か、使う server の範囲）が変わったので止めた。もう一度送ってほしい`);
        }
      };
      if (picked !== undefined) {
        if (model !== undefined) throw new RemoteAgentRefusal("model-conflict", `server「${server}」にはこの session のエージェントの選択（${picked.pluginId} / ${picked.modelId}）が在るので、model の引数は付けられない（どちらも無視しない）。model を外すか、選択を消す`);
        const answer = await link.freshServerInfo(server);
        assertUnchanged();
        const r = judgeSelection(answer, server, picked);
        if (r.state !== "usable" || !answer.ok) throw stopped(r.state === "usable" ? "unreachable" : r.state, r.message ?? "");
        // 照らした後に、同じ名前が別の登録（起こし直した server・別の server）へ替わっていれば送らない
        const now = await link.peerOf(server);
        assertUnchanged();
        if (!now.ok) throw stopped("unreachable", `server「${server}」を照らした後、送る前に相手を確かめられない: ${now.why}。送らない`);
        if (now.peerId !== answer.peerId) throw stopped("unreachable", replacedText(server));
        // 選択の形（version 1 / 2）を、今聞いた能力と、今のカタログの採用の状態で決める（待ちを挟まない）
        const n = negotiateSelection(answer.info.workerCapabilities, server, picked, opts.catalog?.(), opts.newRequestId ?? randomUUID);
        if (!n.ok) throw stopped(n.kind, n.message);
        checked = { peerId: answer.peerId, agentSelection: n.agentSelection, ...(n.requestId !== undefined ? { requestId: n.requestId } : {}) };
        if (n.agentSelection.version === 2) log(`remote launch の選択 version 2: parent-id=${parentId} server=${server} plugin=${n.agentSelection.pluginId}@${n.agentSelection.pluginVersion} catalogRevision=${n.agentSelection.catalogRevision} requestId=${n.requestId}`);
        // ここから link.launch が送るまで、待ち（await）を挟まない
      }
      const schema = opts.schema?.();
      const workerArgs = checked === undefined ? opts.workerArgs?.() : undefined;
      const center = opts.center?.();
      // 候補が 2 個以上の時、旧い server（ws 1 個）と schema の URL が使う host を log に残す（publicHost が無ければ候補の先頭。先頭は interface の並び次第）
      if (center !== undefined && center.hosts.length >= 2) log(`launch の ws・schema の host: ${hostOfUrl(ws)}（候補 ${center.hosts.length} 個: ${center.hosts.join(", ")}。旧い server と schema はこの 1 個だけを使う）`);
      const launch: LaunchInput = { parentId, ...(model !== undefined ? { model } : {}), prompt: input.prompt, ws, ...(center !== undefined ? { center } : {}), ...(schema !== undefined ? { schema } : {}), ...(workerArgs !== undefined ? { workerArgs } : {}), ...(checked !== undefined ? { agentSelection: checked.agentSelection } : {}), ...(checked?.requestId !== undefined ? { requestId: checked.requestId } : {}) };
      const peerId = checked?.peerId ?? named?.peerId;
      if (peerId === undefined) await link.launch(server, launch, undefined, noNewSelection);
      else {
        await link.launch(server, launch, peerId).catch((e: unknown) => {
          if (isPeerNotFound(e)) throw checked !== undefined ? stopped("unreachable", replacedText(server)) : e;
          if (isBrokerAnswer(e)) throw e;
          // broker に届かない・答えが返らない: 生の文（fetch failed など）は log にだけ出す
          log(`remote launch を送れない: parent-id=${parentId} server=${server} ${e instanceof Error ? e.message : String(e)}`);
          throw stopped("unreachable", `server「${server}」へ起動を送れたか確かめられない: ${NO_BROKER_TEXT}か、答えが返らない。broker が戻ってから、もう一度送ってほしい（途中で切れた時は、届いている事も在る）`);
        });
      }
      break;
      } catch (e) {
        if (!(e instanceof Reselect)) throw e;
        if (++tries >= MAX_RESELECT) throw stopped("settings-changed", `server「${server}」へ送る間に、この session のエージェントの選択が替わり続けたので止めた。もう一度送ってほしい`);
      }
      }
      const agent = checked === undefined ? undefined : { pluginId: checked.agentSelection.pluginId, modelId: checked.agentSelection.modelId, ...(checked.requestId !== undefined ? { requestId: checked.requestId } : {}) };
      let rec = find(input.owner, server);
      if (!rec) {
        rec = { remote_id: remoteIdOf(parentId, server), session: input.owner, server, serverName: server, ...(model !== undefined ? { model } : {}), ...agent, createdAt: new Date(nowMs()).toISOString() };
        records.push(rec);
      } else {
        rec.remote_id = remoteIdOf(parentId, server);
        if (model !== undefined) rec.model = model;
        else delete rec.model;
        delete rec.pluginId;
        delete rec.modelId;
        delete rec.requestId;
        Object.assign(rec, agent);
      }
      if (server !== input.server) {
        rec.launchedAs = input.server;
        // 選択を持つ前に、id のまま作った控えが在れば、名前の控え 1 つにまとめる
        const byId = find(input.owner, input.server);
        if (byId) records.splice(records.indexOf(byId), 1);
      }
      await persist();
      wake();
      opts.memoryEvents?.task(input.owner, { capId: parentId, taskId: newLaunchId(), goal: input.prompt });
      log(`remote launch: parent-id=${parentId} server=${server} model=${model ?? "(指定なし)"}${agent !== undefined ? ` agent=${agent.pluginId}/${agent.modelId}` : ""}`);
      return { remote_id: remoteIdOf(parentId, server), server, ...(model !== undefined ? { model } : {}), ...(checked?.requestId !== undefined ? { requestId: checked.requestId } : {}), sent: true };
    },

    async stop({ owner, server: given }) {
      checkOwner(owner);
      checkServer(given);
      if (gate.loading || opts.ready) await loaded();
      const server = await serverOfRecord(given, owner);
      const rec = find(owner, server);
      const parentId = capSessionName(owner);
      // server の名前が broker の表に居ない（止まっている・broker から一時的に外れている・名前が変わった）時は stop を送れない。控えが在れば、控えだけ消す（消せないと、古い名前の控えが残り続ける）
      let gone: string | undefined;
      try {
        await link.stop(server, parentId);
      } catch (e) {
        if (!rec) await explainGone(server, e, owner);
        if (!isPeerNotFound(e)) throw e;
        gone = await goneMessage(server, owner);
      }
      let forgotten = false;
      // 同じ owner・server の stop が並行すると、送信を待つ間に先の stop が控えを消している。その時は何も消さない（splice(-1, 1) は末尾の別の控えを消す）
      const at = rec ? records.indexOf(rec) : -1;
      if (at >= 0) {
        records.splice(at, 1);
        forgotten = true;
        // 同じ cap の名前（同じ session）で他の server の控えが残っていなければ、ws の記録も消す
        if (!records.some((r) => parentOf(r) === parentId)) tracker.forget(parentId);
        await persist();
      }
      // 並行した 2 つ目の stop は、控えを自分では消していない（先の stop が消した）
      const note =
        gone === undefined
          ? undefined
          : `stop は送れなかった（${forgotten ? "控えは消した" : "控えは、並行した先の remote_stop が消した"}。worker は止めていない。server が同じ名前で戻ったら、もう一度 remote_stop を送れば止められる）: ${gone}`;
      wake();
      log(`remote stop: parent-id=${parentId} server=${server} forgotten=${forgotten}${note !== undefined ? " sent=false（server が broker の表に居ない）" : ""}`);
      return { remote_id: remoteIdOf(parentId, server), server, sent: note === undefined, forgotten, ...(note !== undefined ? { note } : {}) };
    },

    async reply({ owner, server: given, session_id, order, content }) {
      if (owner !== undefined) checkOwner(owner);
      checkServer(given);
      if (session_id.length === 0 || session_id.includes("\0")) throw new Error("session_id が不正（空・NUL 文字は不可）");
      if (content !== undefined && content.includes("\0")) throw new Error("content が不正（NUL 文字は不可）");
      if (gate.loading || opts.ready) await loaded();
      if (owner !== undefined) checkScope(owner, given);
      // owner の無い desktop の口は控えを引かないので、渡された server のまま送る
      const server = owner === undefined ? given : await serverOfRecord(given, owner);
      await link.reply(server, { sessionId: session_id, order, ...(content !== undefined ? { content } : {}) });
      if (owner !== undefined) {
        const rec = find(owner, server);
        opts.memoryEvents?.reply(owner, { capId: rec?.remote_id ?? remoteIdOf(capSessionName(owner), server), workerId: session_id, text: order === "answer" ? (content ?? "") : order });
      }
      log(`remote reply: server=${server} session-id=${session_id} order=${order}`);
      return { server, session_id, order, sent: true };
    },

    conflictsWith(name, mode, oldName) {
      const cid = capSessionName(name);
      for (const r of records) {
        if (mode === "create") {
          if (parentOf(r) === cid && r.session !== name) return `name の cap の名前（${cid}）を別の session（${r.session}）の remote の控えが持っている。remote_stop で消すまで再利用できない: ${name}`;
        } else if (r.session !== oldName && (r.session === name || parentOf(r) === cid)) {
          return `name に remote の控えが残っている（${r.remote_id} session=${r.session}）。remote_stop で消すまで再利用できない: ${name}`;
        }
      }
      return null;
    },

    async renameSession(oldName, newName) {
      if (gate.loading) await gate.wait();
      let n = 0;
      for (const r of records) {
        if (r.session !== oldName) continue;
        r.session = newName;
        r.remote_id = remoteIdOf(capSessionName(newName), r.server);
        n++;
      }
      if (n > 0) await persist();
      log(`remote の session を付け替えた: ${oldName} -> ${newName} (控え ${n} 件)`);
      return n;
    },

    summary: summarize,
    servers: () => [...new Set(records.map((x) => x.server))],

    list: (filter) => {
      const allowed = filter?.owner !== undefined && filter.includeOutOfScope !== true ? opts.serversOf?.(filter.owner) : undefined;
      return records
        .filter((r) => filter?.owner === undefined || r.session === filter.owner)
        .filter((r) => allowed === undefined || r.session !== filter?.owner || inRange(r.server, allowed))
        .map(viewOf);
    },

    scopeOf: (owner) => {
      const servers = opts.serversOf?.(owner);
      return { servers, out_of_scope: servers === undefined ? 0 : records.filter((r) => r.session === owner && !inRange(r.server, servers)).length };
    },

    async wait({ remote_id, server: given, owner, timeoutSec }) {
      const sec = Math.min(Math.max(timeoutSec ?? WAIT_DEFAULT_SEC, 1), WAIT_MAX_SEC);
      if (gate.loading || opts.ready) await loaded();
      const server = given === undefined ? undefined : await serverOfRecord(given, owner);
      let targets = records.filter((r) => (owner === undefined || r.session === owner) && (remote_id === undefined || r.remote_id === remote_id) && (server === undefined || r.server === server));
      if (remote_id === undefined && server === undefined && owner === undefined) throw new Error("remote_id を省略するには owner（session）が必要");
      if (targets.length === 0) throw new Error(`待つ remote が無い${remote_id !== undefined ? `: ${remote_id}` : ""}`);
      targets = [...targets];
      const has = (t: RemoteRecord): boolean => records.includes(t);
      const check = (): RemoteView | undefined => {
        // ws の書き込みを 1 回も見ていない間は返らない。1 回見た後は、つながっている間は返らず、切れて猶予（15 秒）で返る
        for (const t of targets) if (has(t) && tracker.lastAt(parentOf(t)) !== undefined && stateOf(t) === "stopped") return viewOf(t);
        return undefined;
      };
      const deadline = nowMs() + sec * 1000;
      for (;;) {
        const hit = check();
        if (hit) return hit;
        const alive = targets.filter(has);
        if (alive.length === 0) throw new Error("待っていた remote が止められた");
        const left = deadline - nowMs();
        if (left <= 0) return viewOf(alive[0]!);
        // 次に「止まっている」へ変わる時刻（最後の書き込み + 無音の長さ）か、書き込み・控えの変化か、timeout の早い方まで待つ
        const nextStop = Math.min(...alive.map((t) => { const last = tracker.lastAt(parentOf(t)); const at = tracker.stopAt(parentOf(t)); return last === undefined || at === undefined ? Infinity : at - nowMs(); }));
        const waitMs = Math.max(10, Math.min(left, nextStop + 10));
        await new Promise<void>((resolve) => {
          const t = setTimeout(done, waitMs);
          const w = (): void => done();
          function done(): void {
            clearTimeout(t);
            waiters.delete(w);
            resolve();
          }
          waiters.add(w);
        });
      }
    },

    close() {
      gate.stop("center が終わる");
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
  // launch・reply の宛先が agent-messenger に居ない時は、今 登録されている server と手当ての案内を error に付ける
  const { send, reply } = manager;
  manager.send = (input) => send(input).catch((e: unknown) => explainGone(input.server, e, input.owner));
  manager.reply = (input) => reply(input).catch((e: unknown) => explainGone(input.server, e, input.owner));
  return manager;
}
