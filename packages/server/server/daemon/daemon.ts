import { mkdir } from "node:fs/promises";
import { hostname, loadavg } from "node:os";
import { join } from "node:path";
import { startBroker } from "@unagents/messenger-broker";
import { createMessengerClient } from "@unagents/messenger-client";
import type { MessengerClient } from "@unagents/messenger-client";
import {
  MESSENGER_PROTOCOL,
  PROTOCOL_NAME,
  SERVER_VERSION_PATTERN,
  type MaxParallelState,
} from "@agent-hand/bantou-protocol";
import { createAgentHost, type AgentHost } from "../worker/agents";
import { createCenterAsker, describeCenter, loadCenterBook } from "../stores/centers";
import { createCatalogSync, createReconnectWatch, type PrepareStates } from "../catalog/catalog-sync";
import { createCatalogPreparer, pluginStoreRoot, type CatalogPreparer } from "../catalog/catalog-prepare";
import { loadCatalogStore } from "../stores/catalog-store";
import { availableCpus, DEFAULT_MAX_PARALLEL, loadConfig, writeConfigMaxParallel } from "../config/config";
import { log } from "../utils/log";
import { setBashWorkspace } from "../workspace/bash";
import { type McpListener } from "../workspace/mcp";
import { buildServerName, readMachineId } from "./name";
import { createPendingPersister, takePending, type PendingJob } from "../stores/pending";
import { clearRunning, createRunningBook, killWorkerGroup, orphanGroupAlive, processAlive, readRunning, type KillResult } from "../worker/running";
import { createNoticeBox } from "../stores/notices";
import { createOutbox, peerHeardAfter } from "../stores/outbox";
import { createWorkQueue, LOAD_FACTOR, type Job } from "../worker/queue";
import { createSelfUpdater, type SelfUpdater, type SelfUpdaterDeps } from "./update";
import { removeReadyFile, writeReadyFile } from "./ready";
import { stateStore } from "../stores/state";
import { createWorkerJob, STOP_GRACE_MS, type WorkerDeps, type WorkerRunInput } from "../worker/worker";
import { createBrokerVersion } from "./broker-version";
import { firstLine } from "../utils/text";
import { createDispatcher } from "../messenger/dispatcher";

/** center へ返す protocol の message に付ける messenger の meta（bantou protocol の登録と同じ値）。 */
export const REPLY_META = { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version };

/** 自分の broker へ接続する URL。全 IF bind の時は loopback。 */
export function brokerUrl(bind: string, port: number): string {
  const host = bind === "" || bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** 起動済みの daemon。stop は実行中の claude・peer・broker を止める（プロセス終了は呼び出し側）。 */
export interface Daemon {
  /** reason は止める訳（update・SIGTERM など）。動いたまま残る worker の記録に書き、次の起動の知らせの文に使う。 */
  stop(reason?: string): Promise<void>;
  /** process の終了コード。 */
  exitCode(): number;
  /** agent-messenger に登録した名前。 */
  name: string;
}

/** daemon が使う外部資源。/mcp の listener は Nitro の h3App が要るので plugin から渡す。 */
export interface DaemonDeps {
  /** bantou protocol 定義（protocol.json を含む dir）。空なら protocol 登録を行わず名前待受のみ。 */
  protocolDir?: string;
  startMcp: (opts: { port: number; bind: string }) => Promise<McpListener>;
  /** 自分の npm 版（server-info の答え）。未指定は "unknown"（答えない）。 */
  serverVersion?: string;
  /** 名前の prefix（起動 option --name-prefix）。config の namePrefix より優先する。 */
  namePrefix?: string;
  /** 機械の ID の読み方（テストで差し替える）。 */
  machineId?: () => string;
  /** CPU 数と 1 分の負荷平均（テストで差し替える）。 */
  cpus?: () => number;
  loadavg1?: () => number;
  /** plugin の registry・許可（テストで差し替える）。 */
  agents?: AgentHost;
  /** プラグインの準備状態の取り方（#82。省略時は「準備の仕組みが無い」）。 */
  prepareStates?: PrepareStates;
  /** 採用版の準備（#84 EP-U4a。テストで差し替える。省略時は workspace の plugin-cache に host の読み取り設定で用意する）。 */
  preparer?: CatalogPreparer;
  /** agent-messenger の client の作り方（テストで差し替える）。 */
  createClient?: typeof createMessengerClient;
  /** 自己更新の入れ替えのための終了を頼む（plugin の shutdown）。未指定なら自己更新は動かさない。 */
  requestExit?: (reason: string) => void;
  /** 最新版の見方（テストで差し替える。既定は npx）。 */
  fetchLatest?: SelfUpdaterDeps["fetchLatest"];
  /** 起動の時の、前の実行の worker の止め方（テストで差し替える）。 */
  killLeftover?: (pid: number, started: string | undefined, workerId: string) => Promise<KillResult>;
  /** 起動の時に cap へ送れなかった知らせの送り直しの間隔（ms。テストで差し替える）。 */
  noticeRetryMs?: number;
  /** 送信箱の周回・送り直しの間隔（テストで縮める）。 */
  outboxTickMs?: number;
  /** 古い broker の宛先確認までの待ち（テストで縮める）。 */
  outboxVerifyMs?: number;
  /** 送信箱の file を書く前の遅れ（ms。テストで結果の書き込みの遅れを作る）。 */
  outboxWriteDelayMs?: number;
}

/** stop が、終わった worker の結果の書き込みを待つ上限（ms）。 */
export const SETTLE_WAIT_MS = 5000;

/** 待ちに入ってから、起動の時に起こさない長さ（ms）。 */
export const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** 設定を読み込んで起動し、常駐物を返す。シグナルと exit は呼び出し側（plugin）が担う。 */
export async function startDaemon(configPath: string, deps: DaemonDeps): Promise<Daemon> {
  log("起動");
  const config = await loadConfig(configPath);
  log(`設定読込: ${configPath} (workspace=${config.workspace})`);
  // 名前: 機械の ID が読めなければ起動しない
  const prefix = deps.namePrefix ?? config.namePrefix;
  const name = buildServerName((deps.machineId ?? readMachineId)(), prefix);
  log(`名前: ${name}`);
  await mkdir(config.workspace, { recursive: true });
  // worker の記録（cap ごとの state.json）。この process の daemon・worker・bash の道具が同じ物を使う
  const states = stateStore(config.workspace, log);

  const { port: wantPort, bind, discovery, token } = config.broker;
  const broker = await startBroker({
    port: wantPort,
    bind,
    token,
    discovery: discovery === "on",
    stateFile: join(config.workspace, "broker.json"),
  });
  log(`broker 起動: port=${broker.port} bind=${bind} discovery=${discovery} token=${token ? "有" : "無"} id=${broker.id}`);
  if (!["127.0.0.1", "::1", "localhost"].includes(bind) && token === "") {
    log(`警告: token 無しで ${bind} に bind。LAN から誰でも指示を送れる`);
  }

  let mcp: McpListener;
  try {
    mcp = await deps.startMcp(config.mcp);
  } catch (e) {
    await broker.close().catch(() => {});
    throw e;
  }
  const mcpUrl = `${brokerUrl(config.mcp.bind, mcp.port)}/mcp`;
  log(`mcp 起動: url=${mcpUrl} bind=${config.mcp.bind}`);

  const cpus = deps.cpus ?? availableCpus;
  // 前の実行が残した「動いている worker」の記録（想定外の終わりで残る）。今の実行の記録を書く前に読む
  const leftover = await readRunning(config.workspace);
  const running = createRunningBook(config.workspace, log);
  // queue の待ちは変わるたびに file に持つ（想定外に終わっても次の起動で続ける）
  let persistPending = (): void => {};
  const queue = createWorkQueue({
    maxParallel: config.session.maxParallel,
    cpus,
    loadavg1: deps.loadavg1 ?? (() => loadavg()[0] ?? 0),
    log,
    onChange: () => persistPending(),
  });
  const pendingFile = createPendingPersister(config.workspace, () => queue.waiting(), log);
  log(`worker の同時実行の上限: ${config.session.maxParallel}（設定=${config.session.maxParallelSetting ?? "なし"}、cpus=${cpus()}、負荷平均が cpus × ${LOAD_FACTOR} を超えている間は新しく起こさない）`);
  // 同時実行数: center の max-parallel で config.json を書き換え、queue に効かせる（書き込みは 1 つずつ）
  let maxParallelSetting = config.session.maxParallelSetting ?? null;
  const maxParallelState = (): MaxParallelState => ({ setting: maxParallelSetting, default: DEFAULT_MAX_PARALLEL, effective: maxParallelSetting ?? DEFAULT_MAX_PARALLEL });
  let maxParallelChain: Promise<unknown> = Promise.resolve();
  const setMaxParallel = (value: number | null): Promise<MaxParallelState> => {
    const run = maxParallelChain.then(async () => {
      await writeConfigMaxParallel(configPath, value);
      maxParallelSetting = value;
      queue.setMaxParallel(maxParallelState().effective);
      return maxParallelState();
    });
    maxParallelChain = run.catch(() => {});
    return run;
  };
  const serverVersion = deps.serverVersion ?? "unknown";
  const brokerVer = createBrokerVersion();
  let client!: MessengerClient;
  let protocolSet = false;
  let closing = false;

  // center の居場所の覚え（center の名前ごと。再起動をまたぐ: <workspace>/centers.json）
  const centers = await loadCenterBook(config.workspace, log);
  // center への聞き直し（center-info、center 無し）と、覚えの置き換わりの知らせ（centers.ts の createCenterAsker。値は持たない）
  const asker = createCenterAsker({
    send: (to) => (closing ? Promise.reject(new Error("停止中")) : client.send(to, JSON.stringify({ protocol: PROTOCOL_NAME, callType: "status", order: "center-info" }), "pull", REPLY_META)),
    log,
  });

  // カタログの永続コピーと同期（登録済みの Center へ照会する）
  const catalogStore = await loadCatalogStore(config.workspace, log);
  let catalogRawSend: ((...a: Parameters<typeof client.send>) => ReturnType<typeof client.send>) | undefined;
  const catalogPreparer = deps.preparer ?? createCatalogPreparer({ storeDir: pluginStoreRoot(config.workspace), log });
  const catalogSync = createCatalogSync({
    store: catalogStore,
    preparer: catalogPreparer,
    centers,
    send: async (to, text) => {
      if (closing) throw new Error("停止中");
      // 再接続の検出に入れないため、watch を掛ける前の send で出す
      await (catalogRawSend ?? client.send.bind(client))(to, text, "pull", REPLY_META);
    },
    ...(deps.prepareStates !== undefined ? { prepareStates: deps.prepareStates } : {}),
    log,
  });

  // server → cap の送信箱（結果・質問・失敗の知らせは file に書いてから送る）。client は接続の後に使う
  const outbox = await createOutbox({
    workspace: config.workspace,
    send: async (to, text) => {
      if (closing) throw new Error("停止中");
      const r = (await client.send(to, text, "pull")) as { to_id?: string };
      return { to_id: r?.to_id };
    },
    brokerVersion: () => brokerVer.version(),
    peerAlive: async (id, sentAt) => peerHeardAfter((await client.listPeers("all")) as Array<{ id?: string; last_seen?: string }>, id, sentAt),
    log,
    ...(deps.outboxTickMs !== undefined ? { tickMs: deps.outboxTickMs, retryMinMs: deps.outboxTickMs, retryMaxMs: deps.outboxTickMs * 4 } : {}),
    ...(deps.outboxVerifyMs !== undefined ? { verifyMs: deps.outboxVerifyMs } : {}),
    ...(deps.outboxWriteDelayMs !== undefined ? { writeDelayMs: deps.outboxWriteDelayMs } : {}),
  });
  // 終わった worker の結果の書き込み（enqueue と running の記録の消し）の途中の物。stop が待つ
  const settling = new Set<Promise<void>>();
  // plugin の registry と許可。probe は起動の時と一定の間隔で行い、失敗しても server は止めない
  const agents: AgentHost = deps.agents ?? createAgentHost({ config, log });
  await agents.start().catch((e: unknown) => log(`agent の probe に失敗（続ける）: ${e instanceof Error ? e.message : String(e)}`));
  const workerDeps: WorkerDeps = {
    config,
    agents,
    centers: {
      get: (n) => centers.get(n),
      reached: (n) => asker.reached(n),
      unreachable: (n) => asker.ask(n, "候補の全部に繋げない"),
      watch: (n, fn) => asker.watch(n, fn),
    },
    running,
    outbox,
    settling,
    mcpUrl: () => mcpUrl,
    // server → cap は、ふつうの agent-messenger の message（meta.protocol を付けない）。宛先は parent-id の名前、delivery は pull（本文は受け手が check_messages で読む。push は本文の長さに上限があるので使わない）
    sendToCap: async (to, body) => {
      await client.send(to, JSON.stringify(body), "pull");
    },
    log,
  };
  const makeJob = (input: WorkerRunInput, kind: "launch" | "reply", onSettled: () => void): Job => createWorkerJob(workerDeps, input, kind, onSettled);
  let updater: SelfUpdater | undefined;
  const dispatcher = createDispatcher({
    workspace: config.workspace,
    sendToCap: workerDeps.sendToCap,
    serverVersion,
    queue: { submit: (j) => queue.submit(j), stop: (parentId) => {
      // stop: その cap 宛ての、答え待ちの質問は届けない（stop された worker の結果は届ける）
      void outbox.cancelQuestionsTo(parentId).catch(() => {});
      return queue.stop(parentId);
    } },
    makeJob,
    catalog: catalogSync,
    capabilities: () => agents.workerCapabilities(),
    maxParallel: { state: maxParallelState, set: setMaxParallel },
    centers: {
      set: (n, c) => {
        if (centers.set(n, c)) {
          log(`center の居場所を覚えた: center=${n} ${describeCenter(c)}`);
          // 動いている worker の tracker: 使っている宛先が新しい候補に無ければ、閉じて繋ぎ直す
          asker.changed(n);
        }
      },
      forget: (n) => {
        if (centers.forget(n)) {
          log(`center の居場所の覚えを消した（center の無い launch）: center=${n}`);
          asker.changed(n);
          // コピーの Center が外れたら、コピーを捨てて、登録されている Center から完全版を取る
          void catalogSync.reconcile("Center の替え").catch((e: unknown) => log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
        }
      },
    },
    // center へは、送ってきた名前に返す（meta 付き）
    replyToSender: async (to, text) => {
      await client.send(to, text, "pull", REPLY_META);
    },
    log,
  });

  // 前の実行が残した物の片付けは、messenger の接続の前に済ませる（接続の後に来た launch の記録を消さない）
  const notices = await createNoticeBox({
    workspace: config.workspace,
    // 失敗の知らせも送信箱を通す（固定の id。送れなければ送信箱が送り直す）
    send: async (to, body, n) => {
      const id = `n-${n.key.replace(/[^A-Za-z0-9_-]/g, "_")}-${Date.parse(n.created_at)}`;
      await outbox.enqueue({ id, to, worker_id: n.worker_id, body: { ...body, "report-id": id, "worker-id": n.worker_id } });
    },
    log,
    ...(deps.noticeRetryMs !== undefined ? { retryMs: deps.noticeRetryMs } : {}),
  });
  // 前の実行が file に持った queue の待ち（launch / reply）。自己更新の再起動・停止・想定外の終わりのどれでも続ける
  const pending = await takePending(config.workspace).catch((e: unknown) => {
    log(`queue の待ちの file を読めない: ${e instanceof Error ? e.message : String(e)}`);
    return { jobs: [] as PendingJob[], skipped: 0 };
  });
  if (pending.jobs.length > 0 || pending.skipped > 0) {
    log(`前の実行の queue の待ちを続ける: ${pending.jobs.length} 件（読めずに外した ${pending.skipped} 件）`);
  }
  const leftoverIds = new Set(leftover.map((r) => r.worker_id));
  // 前の running の記録と重なって起こさない reply の待ち（知らせの文に、その返答の本文の最初の 1 行を入れる）
  const skippedReplies = new Map<string, string>();
  for (const j of pending.jobs) {
    if (j.kind === "reply" && leftoverIds.has(j.input.workerId) && !skippedReplies.has(j.input.workerId)) skippedReplies.set(j.input.workerId, firstLine(j.input.prompt));
  }
  for (const r of leftover) {
    // 結果が送信箱に在る worker は、想定外に終わったのではない（結果は送信箱が送る）
    const hasReport = outbox.has(r.worker_id, r.started_at);
    // 前の実行の worker がまだ居れば止める（結果を返す job が無いので、生かしておかない）。起動時刻が一致した時だけ kill する
    let maybeLeft = false;
    let maybeOrphan = false;
    let orphan = false;
    let stuck = false;
    // 頭（pid）が居なくても group の残り（前の worker の子）が居れば止める
    if (r.pid !== undefined && (processAlive(r.pid, r.pid_started) || orphanGroupAlive(r.pid))) {
      log(`前の実行の worker の process がまだ居るので止める: parent_id=${r.parent_id} worker_id=${r.worker_id} pid=${r.pid}`);
      const result = await (deps.killLeftover ?? ((pid, started, workerId) => killWorkerGroup(pid, started, STOP_GRACE_MS, log, undefined, undefined, { workerId })))(
        r.pid,
        r.pid_started,
        r.worker_id,
      );
      if (result === "orphan") {
        orphan = true;
        log(`前の実行の worker の子の process が残っていたので止めた: worker_id=${r.worker_id} pid=${r.pid}`);
      }
      if (result === "stuck") {
        stuck = true;
        log(`前の実行の worker の process を止められない: worker_id=${r.worker_id} pid=${r.pid}`);
      }
      if (result === "orphan_unverified") {
        maybeOrphan = true;
        log(`前の実行の worker の頭は居ないが group が居る。前の worker の物と確かめられないので止めない（残っているかもしれない）: worker_id=${r.worker_id} pid=${r.pid}`);
      }
      if (result === "unverified") {
        maybeLeft = true;
        log(`前の実行の worker の process の起動時刻を確かめられないので止めない（残っているかもしれない）: worker_id=${r.worker_id} pid=${r.pid}`);
      }
    }
    if (hasReport) {
      log(`前の実行の worker の結果は送信箱に在るので、想定外の終わりの知らせは出さない（残った process の後始末は済ませた）: worker_id=${r.worker_id}`);
      continue;
    }
    const why = r.stop_reason !== undefined ? `server が停止・更新され、worker が止まった（${r.stop_reason}）` : "server が想定外に終わり、worker が止まった";
    log(`${why}ので失敗にした: parent_id=${r.parent_id} worker_id=${r.worker_id} sender=${r.sender ?? "(不明)"} started_at=${r.started_at}`);
    const reply = skippedReplies.get(r.worker_id);
    const extra = [
      ...(orphan ? [`前の worker の子の process（group=${r.pid}）が残っていたので止めた`] : []),
      ...(stuck ? [`前の worker の process（pid=${r.pid}）が残っている（止められなかった）`] : []),
      ...(maybeOrphan ? [`前の worker の子の process（group=${r.pid}）が残っているかもしれない（確かめられないので止めていない）`] : []),
      ...(maybeLeft ? [`前の worker の process（pid=${r.pid}）が残っているかもしれない（起動時刻を確かめられないので止めていない）`] : []),
      ...(reply !== undefined ? [`待っていた返答（reply）は起こさなかった: ${reply}`] : []),
    ];
    await notices.add({
      key: `running:${r.worker_id}`,
      to: r.parent_id,
      worker_id: r.worker_id,
      content: `${why}: worker_id=${r.worker_id} started_at=${r.started_at}${extra.map((x) => `\n${x}`).join("")}`,
    });
  }
  if (leftover.length > 0) {
    await clearRunning(config.workspace).catch((e: unknown) => log(`前の実行の worker の記録を消せない: ${e instanceof Error ? e.message : String(e)}`));
  }
  const restore: PendingJob[] = [];
  for (const j of pending.jobs) {
    // 前の実行で既に起きていた（running の記録に在る）job は起こさない（上の知らせだけ）
    if (leftoverIds.has(j.input.workerId)) {
      log(`戻した ${j.kind} は前の実行で起きていたので起こさない: worker_id=${j.input.workerId}`);
      continue;
    }
    if (j.queuedAt !== undefined && Date.now() - Date.parse(j.queuedAt) > PENDING_MAX_AGE_MS) {
      log(`戻した ${j.kind} は待ちに入ってから 24 時間を越えたので起こさない: parent_id=${j.input.parentId} worker_id=${j.input.workerId} queued_at=${j.queuedAt}`);
      await notices.add({
        key: `pending:${j.kind}:${j.input.workerId}`,
        to: j.input.parentId,
        worker_id: j.input.workerId,
        content: `待ちの間に server が止まり、24 時間を越えたので起こさない: worker_id=${j.input.workerId} queued_at=${j.queuedAt}`,
      });
      continue;
    }
    restore.push(j);
  }

  // 実行中の指示。claude の実行は数分かかるので全体は直列にしない
  const inflight = new Set<Promise<void>>();
  try {
    // 接続先は agent-messenger の通常の解決（env → config → UDP 発見 → ローカル fallback）に任せる。
    // broker は同じ名前の登録を断らない（同じ pid・同じ hostname の古い登録だけ外す）。SIGKILL 等で落ちた前の登録は heartbeat の期限（60〜90 秒）まで表に残り、その間は同じ名前が並ぶ（center は名前を peer の id に解決して送る）。
    // connect / setProtocol の例外はそのまま起動失敗
    client = (deps.createClient ?? createMessengerClient)({
      name,
      summary: `${hostname()} ${config.workspace}`,
      autoStartBroker: false,
      log: (m) => {
        brokerVer.noteLog(m);
        log(`messenger: ${m}`);
      },
    });
    // 再接続の合図: messenger-client 0.10.0 に接続状態の合図が無いので、送信の失敗の後の最初の成功を再接続とみなして Center へカタログを照会する
    const watchSend = createReconnectWatch(() => {
      if (closing) return;
      for (const n of centers.names()) void catalogSync.queryCenter(n, "Server の再接続").catch((e: unknown) => log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
    });
    const rawSend = client.send.bind(client);
    catalogRawSend = rawSend;
    client.send = async (...args: Parameters<typeof rawSend>) => {
      try {
        const r = await rawSend(...args);
        watchSend(true);
        return r;
      } catch (e) {
        watchSend(false, e);
        throw e;
      }
    };
    client.onMessage((m) => {
      // 入れ替えのための終了中（updater が restarting）は、届いた指示を捨てずに queue へ入れる（stop が file に持ち直す）。それ以外の停止中は受けない
      if (closing && !updater?.restarting()) return;
      const p: Promise<void> = dispatcher
        .handle(m)
        .catch((e: unknown) => log(`エラー: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => inflight.delete(p));
      inflight.add(p);
    });
    await client.connect();
    log(`peer 登録: name=${name} id=${client.peer.id}`);
    if (deps.protocolDir) {
      const info = await client.setProtocol(deps.protocolDir);
      protocolSet = true;
      log(`protocol 登録: ${info.name}@${info.version} hash=${info.hash} dir=${deps.protocolDir}`);
    } else {
      log("protocol 未指定のため登録しない（名前待受のみ）");
    }
  } catch (e) {
    await client?.close().catch(() => {});
    await mcp.close().catch(() => {});
    await broker.close().catch(() => {});
    throw e;
  }
  setBashWorkspace(config.workspace);

  // 起動時の聞き直し: 止まっている間に center の address が変わっていても、覚えている center から最新の居場所を受け直す（queue の待ちを続ける前に送る）
  for (const n of centers.names()) asker.ask(n, "起動時");
  // 起動時のカタログの照会（登録済みの Center へ。届かなければバックオフで日次の確認が続ける）
  await catalogSync.dropOrphanCopy().catch((e: unknown) => log(`カタログのコピーを捨てられない: ${e instanceof Error ? e.message : String(e)}`));
  // コピーが無ければ完全版の照会は先頭の Center だけ（reconcile と同じ相手。複数へ投げて最初の応答が正本になる筋を作らない）。コピーが在れば差分の照会を全 Center へ
  const startupTargets = catalogStore.get() === undefined ? centers.names().slice(0, 1) : centers.names();
  for (const n of startupTargets) void catalogSync.queryCenter(n, "起動時").catch((e: unknown) => log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
  catalogSync.start();
  catalogSync.prepareStored();
  catalogPreparer.startPrefetch();

  // 前の実行の記録・待ちを、接続の前に読み終えて file を片付けた物を続ける（知らせは送れてから消す。送れなかった物は file に残して送り直す）
  await notices.sendAll();
  notices.start();
  outbox.start();
  void outbox.flush().catch(() => {});
  for (const j of restore) {
    log(`列から戻した ${j.kind}: parent_id=${j.input.parentId} worker_id=${j.input.workerId}`);
    const job = makeJob(j.input, j.kind, () => {});
    if (j.queuedAt !== undefined) job.queuedAt = j.queuedAt;
    queue.submit(job);
  }
  // ここから変わるたびに file に持つ。戻した分は今の待ちで file を書き直す（起きた物は外れる。空なら消す。二重に戻さない）
  persistPending = () => pendingFile.changed();
  persistPending();
  await pendingFile.flush();
  // 自己更新: 一定間隔で最新版を見る（版が x.y.z でない・終了を頼めない時は動かさない）
  if (deps.requestExit !== undefined && SERVER_VERSION_PATTERN.test(serverVersion)) {
    updater = createSelfUpdater({
      workspace: config.workspace,
      serverVersion,
      update: config.update,
      queue,
      ...(deps.fetchLatest !== undefined ? { fetchLatest: deps.fetchLatest } : {}),
      requestExit: deps.requestExit,
      log,
    });
    updater.start();
    log(`自己更新: ${config.update.checkIntervalMs}ms ごとに最新版を見る（待ちの上限 ${config.update.maxWaitMs}ms）`);
  }

  const waitSettling = async (): Promise<void> => {
    if (settling.size === 0) return;
    const n = settling.size;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((r) => {
      timer = setTimeout(() => r("timeout"), SETTLE_WAIT_MS);
    });
    const drained = (async (): Promise<"done"> => {
      // 待つ間に終わった worker の分も待つ
      while (settling.size > 0) await Promise.allSettled([...settling]);
      return "done";
    })();
    const r = await Promise.race([drained, timedOut]);
    clearTimeout(timer);
    if (r === "timeout") log(`終わった worker の結果の書き込みが ${SETTLE_WAIT_MS}ms で済まないので待たずに進む: 残り ${settling.size} 件（待ち始めは ${n} 件）`);
  };

  const stop = async (reason?: string): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      setBashWorkspace(undefined);
      agents.stop();
      notices.close();
      // 先頭で止める: drain 中に停止が来たら「入れ替える」に進ませない（queue を先に閉じるので、drain が抜ける時の resume で worker が起きない）
      queue.close();
      updater?.close();
      // 既に終わった worker の結果の書き込み（送信箱の file と running の記録の消し）が済むまで待つ。送信の終わりは待たない（file が残れば次の起動で続く）。上限 SETTLE_WAIT_MS
      // 終わった直後の worker の続きがまだ走っていない（settling が空）時のため、1 回 event loop を回す
      await new Promise<void>((r) => setImmediate(r));
      await waitSettling();
      outbox.close();
      await Promise.allSettled([...inflight]);
      // 入れ替えの終了なら、待っている間に増えた分も含めて file に持ち直す
      await updater?.flush();
      await removeReadyFile(config.workspace).catch(() => {});
      if (protocolSet) {
        await client.unsetProtocol().then(
          () => log("protocol 解除"),
          (e: unknown) => log(`protocol 解除失敗: ${e instanceof Error ? e.message : String(e)}`),
        );
      }
      // 上の待ちの間に届いた指示も file に持ち直す（client を閉じる前の最後）
      await Promise.allSettled([...inflight]);
      await updater?.flush();
      // 待ちを file に持ったまま終える（次の起動で続ける）
      persistPending();
      await pendingFile.flush();
      // 待ちの job の tracker の ws を閉じる（job は file に持ったので次の起動で続ける）
      for (const j of queue.waiting()) j.release?.();
      // 動いたまま残る worker の記録に止める訳を書く（次の起動の知らせの文）
      // claude の終わりから log の書き終わりまでの間に stop が来た worker の分
      await waitSettling();
      if (reason !== undefined) running.setStopReason(reason);
      await running.flush();
      catalogSync.stop();
      await centers.flush();
      await states.flush();
      await client.close();
      await mcp.close();
      log("mcp 停止");
      await broker.close();
      log("broker 停止");
    } catch (e) {
      log(`終了処理エラー: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // supervisor への「起動できた」合図（更新後の子はこれが無いと巻き戻される）
  await writeReadyFile(config.workspace, serverVersion).catch((e: unknown) =>
    log(`server.ready を書けない: ${e instanceof Error ? e.message : String(e)}`),
  );
  log(`常駐開始: name=${name} version=${serverVersion}`);
  return { stop, exitCode: () => 0, name };
}
