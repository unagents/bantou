import { randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { hostname, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { startBroker } from "@unagents/messenger-broker";
import { createMessengerClient } from "@unagents/messenger-client";
import type { InboundMessage, MessengerClient } from "@unagents/messenger-client";
import {
  MESSENGER_PROTOCOL,
  PROTOCOL_NAME,
  SERVER_VERSION_PATTERN,
  parseServerMessage,
  isCenterEndpoint,
  parseLaunch,
  checkAgentSelection,
  isCatalogEntry,
  type CenterEndpoint,
  type WorkerCapabilities,
  type MaxParallelState,
  type ServerMessage,
  type LaunchRefusalReason,
} from "@agent-hand/bantou-protocol";
import { configureKurocoSdk, createKurocoAgentPlacer, placeReadyKurocoArtifact, type KurocoAgentPlacer, type KurocoSdkPolicy } from "@agent-hand/bantou-agent-bridge/kuroco";
import { createAgentHost, type AgentHost } from "./agents";
import { createCenterAsker, describeCenter, loadCenterBook } from "./centers";
import { createCatalogSync, createReconnectWatch, type CatalogSync, type PrepareStates } from "./catalog-sync";
import { createCatalogPreparer, pluginStoreRoot, type CatalogPreparer, type CatalogPreparerDeps, type CatalogReady } from "./catalog-prepare";
import { adoptedFromCopy, loadCatalogStore } from "./catalog-store";
import { availableCpus, DEFAULT_MAX_PARALLEL, isValidMaxParallel, loadConfig, MAX_PARALLEL_LIMIT, writeConfigMaxParallel } from "./config";
import { log, redactUrl } from "./log";
import { setBashWorkspace } from "./bash";
import { type McpListener } from "./mcp";
import { buildServerName, readMachineId } from "./name";
import { isValidCapName, workerDir } from "./paths";
import { replyPrompt } from "./prompts";
import { createPendingPersister, takePending, type PendingJob } from "./pending";
import { clearRunning, createRunningBook, killWorkerGroup, orphanGroupAlive, processAlive, readRunning, type KillResult } from "./running";
import { createNoticeBox } from "./notices";
import { createOutbox, peerHeardAfter } from "./outbox";
import { createWorkQueue, LOAD_FACTOR, type Job, type WorkQueue } from "./queue";
import { createSelfUpdater, type SelfUpdater, type SelfUpdaterDeps } from "./update";
import { removeReadyFile, writeReadyFile } from "./ready";
import { stateStore } from "./state";
import { createWorkerJob, resumeInput, STOP_GRACE_MS, type WorkerDeps, type WorkerRunInput } from "./worker";
import { createBrokerVersion } from "./broker-version";

/** center へ返す protocol の message に付ける messenger の meta（bantou protocol の登録と同じ値）。 */
export const REPLY_META = { protocol: MESSENGER_PROTOCOL.protocol, version: MESSENGER_PROTOCOL.version };

/** 受信 message の meta の扱い。bantou = bantou protocol、legacy = meta 無し、other = 他 protocol。 */
export function classifyMeta(meta: { protocol?: unknown; version?: unknown } | null | undefined): "bantou" | "legacy" | "other" {
  if (meta === undefined || meta === null) return "legacy";
  return meta.protocol === MESSENGER_PROTOCOL.protocol ? "bantou" : "other";
}

/** 無視ログ用に本文を 1 行・最大 120 文字へ整形する。 */
export function ignoreText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
}

/** 自分の broker へ接続する URL。全 IF bind の時は loopback。 */
export function brokerUrl(bind: string, port: number): string {
  const host = bind === "" || bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind;
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** 指示の概要（ログ用）。prompt・content は先頭 80 文字のみ。 */
export function describeMessage(msg: ServerMessage): string {
  switch (msg.order) {
    case "launch":
      return `parent-id=${msg["parent-id"]} model=${msg.model ?? "(指定なし)"} ws=${redactUrl(msg.ws)}${isCenterEndpoint(msg.center) ? ` center=${describeCenter(msg.center)}` : msg.center !== undefined ? " center=(形が不正)" : ""}${msg.schema !== undefined ? ` schema=${redactUrl(msg.schema.url)}` : ""} prompt=${ignoreText(msg.prompt).slice(0, 80)}`;
    case "stop":
      return `parent-id=${msg["parent-id"]}`;
    case "answer":
      return `session-id=${msg["session-id"]} content=${ignoreText(msg.content).slice(0, 80)}`;
    case "approve":
    case "reject":
      return `session-id=${msg["session-id"]}`;
    case "center-info":
      return `center=${describeCenter(msg.center)}`;
    case "max-parallel":
      return `maxParallel=${ignoreText(JSON.stringify(msg.maxParallel) ?? "undefined").slice(0, 40)}`;
    default:
      return "";
  }
}

/** worker の id（worker の dir の名前）。 */
export const newWorkerId = (): string => `w-${randomBytes(5).toString("hex")}`;

export interface DispatchDeps {
  workspace: string;
  /** server-info の答えの版（npm bantou の版）。 */
  serverVersion: string;
  queue: Pick<WorkQueue, "submit" | "stop">;
  /** worker の実行を Job にする（onSettled は Job が終わった・外された時に 1 回呼ぶ）。 */
  makeJob: (input: WorkerRunInput, kind: "launch" | "reply", onSettled: () => void) => Job;
  /**
   * center の居場所の覚え（center の名前 = message の送り主ごと）。launch の `center` と center-info で置き換え、`center` の無い launch で消す。
   * 省略時は覚えない（launch の時の物だけで動く）。
   */
  centers?: {
    set(name: string, center: CenterEndpoint): void;
    forget(name: string): void;
  };
  /** カタログ同期（2.6.0）。省略時は catalog-sync・catalog-response を無視する。center-info を受けたら照会する（Center の起動・再接続）。 */
  catalog?: Pick<CatalogSync, "onNotice" | "onResponse" | "queryCenter">;
  /**
   * 同時実行数（session.maxParallel）の見方と変え方。set は config.json を書き換えて queue に効かせ、新しい状態を返す（範囲の確かめは dispatcher がする）。
   * 省略時は server-info に maxParallel を入れず、max-parallel には ok: false で答える。
   */
  /** server-info の workerCapabilities（キャッシュから。答える度に probe しない）。省略時は載せず、選択つきの launch は断る。 */
  capabilities?: () => WorkerCapabilities;
  maxParallel?: {
    state(): MaxParallelState;
    set(value: number | null): Promise<MaxParallelState>;
  };
  /** protocol の message（meta 付き）を、送ってきた名前へ返す。 */
  replyToSender: (to: string, text: string) => Promise<void>;
  /** cap（parent-id の名前）へ failed の report を送る。崩れた launch への答えに使う。省略時は log だけ。 */
  sendToCap?: (to: string, body: { status: "failed"; content: string; "request-id"?: string; "refusal-reason"?: LaunchRefusalReason }) => Promise<void>;
  log: (msg: string) => void;
}

export interface Dispatcher {
  /** center → server の 1 通を処理する。guard に通らない物（exec を含む）は無視する。 */
  handle(m: Pick<InboundMessage, "text" | "meta" | "from_id" | "from_name" | "mode">): Promise<void>;
}

/** center → server の message を処理する。server は断らない（空きが無ければ queue で待たせる）。 */
export function createDispatcher(d: DispatchDeps): Dispatcher {
  // refusal（2.6.1）: version 2 の選択の launch を断る時だけ渡す。report に request-id と refusal-reason が対で載る（content の文は変えない）
  const rejectLaunch = async (parentId: string, reason: string, detail: string, refusal?: { requestId: string; reason: LaunchRefusalReason }): Promise<void> => {
    // parent-id が cap の名前として読める時だけ送る。読めなければ log だけ
    if (!isValidCapName(parentId) || d.sendToCap === undefined) { d.log(`断りの送り先（parent-id）が読めない: reason=${reason}`); return; }
    await d.sendToCap(parentId, { status: "failed", content: `worker を起こさなかった: ${detail}`, ...(refusal !== undefined ? { "request-id": refusal.requestId, "refusal-reason": refusal.reason } : {}) }).catch((e: unknown) => d.log(`断りの report を送れない: ${e instanceof Error ? e.message : String(e)}`));
  };
  const handle: Dispatcher["handle"] = async (m) => {
    if (m.mode === "ping") return;
    const from = `${m.from_name}(${m.from_id})`;
    if (classifyMeta(m.meta) === "other") {
      d.log(`無視(他 protocol): from=${from} protocol=${String(m.meta?.protocol)}`);
      return;
    }
    // agentSelection が不正な launch は、待ちに入れる前に、親へ理由つきの失敗を 1 回だけ返す（worker は起こさない）
    const cl = parseLaunch(m.text);
    if (cl.kind === "invalid-selection") {
      d.log(`launch を断る（agentSelection が不正）: from=${from} reason=${cl.reason}`);
      await rejectLaunch(cl.parentId, cl.reason, `agentSelection が不正（${cl.reason}）`);
      return;
    }
    const msg = parseServerMessage(m.text);
    if (!msg) {
      d.log(`無視: from=${from} text=${ignoreText(m.text)}`);
      return;
    }
    d.log(`指示受信: ${msg.callType}/${msg.order} from=${from} ${describeMessage(msg)}`.trimEnd());
    const sender = m.from_name || m.from_id;
    // center の居場所の覚えの鍵は、送り主の名前だけ（名前が空の送り主の id は登録し直しで変わるので、覚えない）
    const centerName = m.from_name ? m.from_name : undefined;
    switch (msg.order) {
      case "launch": {
        // parent-id は cap の path の名前になる。英数字・_・- だけでない物は launch として扱わない（形に合わない物と同じく無視する。center の覚えも変えない）
        if (!isValidCapName(msg["parent-id"])) {
          d.log(`無視(parent-id が cap の名前の形でない): from=${from} parent-id=${ignoreText(msg["parent-id"])}`);
          return;
        }
        // 2.5.0: agentSelection は自分の今の能力で確かめ、知らない plugin / model は待ちに入れる前に断る（別のモデルには替えない）。能力に載せた後で使えなくなった物は起動の時点で断る
        const sel = msg.agentSelection;
        if (sel !== undefined) {
          const chk = d.capabilities === undefined ? ({ ok: false, reason: "unsupported-server" } as const) : checkAgentSelection(d.capabilities(), sel);
          if (!chk.ok) {
            const reason = chk.reason === "unsupported-server" ? "unavailable-plugin" : chk.reason;
            d.log(`launch を断る（agentSelection が今の能力に無い）: from=${from} reason=${reason} plugin=${sel.pluginId}`);
            // 2.6.1: version 2 の選択を受けない server（能力に launchSchemaVersions の 2 が無い）は、断りに request-id と理由（unsupported）を載せる。version 1 と、知らない plugin / model の断りには載せない
            const refusal = sel.version === 2 && chk.reason === "unsupported-server" && typeof msg.requestId === "string" && msg.requestId !== "" ? { requestId: msg.requestId, reason: "unsupported" as const } : undefined;
            await rejectLaunch(msg["parent-id"], reason, `agentSelection を受けられない（${reason}）: plugin=${sel.pluginId} model=${sel.modelId}`, refusal);
            return;
          }
        }
        const workerId = newWorkerId();
        // center の居場所: launch に `center` が在れば覚えを置き換える。無ければ旧い center（2.0.0）なので覚えを消し、ws 1 個で動く。
        // 形が崩れた `center` は launch を捨てない: log を出して `center` 無しとして扱う（必須の ws で動かす。覚えも、center の無い launch と同じく消す）。
        // 名前の無い送り主（centerName が無い）の `center` は覚えない（消えない項目を溜めない）。launch は ws・その launch の center で動かす
        const center = isCenterEndpoint(msg.center) ? msg.center : undefined;
        if (msg.center !== undefined && center === undefined) d.log(`launch の center の形が不正（center 無しとして扱い、ws で動かす）: from=${from} parent-id=${msg["parent-id"]}`);
        if (centerName !== undefined) {
          if (center !== undefined) d.centers?.set(centerName, center);
          else d.centers?.forget(centerName);
        }
        const input: WorkerRunInput = {
          workerId,
          dir: workerDir(d.workspace, msg["parent-id"], workerId),
          parentId: msg["parent-id"],
          ws: msg.ws,
          ...(centerName !== undefined ? { centerName } : {}),
          ...(center !== undefined ? { center } : {}),
          ...(msg.schema !== undefined ? { schema: msg.schema } : {}),
          ...(msg.model !== undefined ? { model: msg.model } : {}),
          ...(msg.workerArgs !== undefined ? { workerArgs: msg.workerArgs } : {}),
          // launch の requestId（2.6.0）: version 2 の選択の時だけ運ぶ（二重起動の防止と、断りの request-id の鍵）。version 1 の launch は今まで通り持たない
          ...(sel !== undefined && sel.version === 2 && typeof msg.requestId === "string" && msg.requestId !== "" ? { requestId: msg.requestId } : {}),
          // version 2 の選択（2.6.0）は作り直さずに渡す（pluginVersion・catalogRevision を落とさない）。version 1 は今まで通りの形
          ...(sel !== undefined ? { agentSelection: sel.version === 2 ? sel : { version: 1 as const, pluginId: sel.pluginId, modelId: sel.modelId, agentOptions: {} } } : {}),
          mode: "new",
          sessionId: randomUUID(),
          prompt: msg.prompt,
        };
        d.queue.submit(d.makeJob(input, "launch", () => {}));
        return;
      }
      case "stop": {
        const r = d.queue.stop(msg["parent-id"]);
        d.log(`停止: parent-id=${msg["parent-id"]} running=${r.running} queued=${r.queued}`);
        return;
      }
      case "answer":
      case "approve":
      case "reject": {
        const sessionId = msg["session-id"];
        // 全部の cap の state.json から探す（旧い workers/ の worker は見ない）
        const found = await stateStore(d.workspace, d.log).findBySession(sessionId);
        if (!found) {
          d.log(`無視(session-id の worker が無い): session-id=${sessionId}`);
          return;
        }
        const input = resumeInput(found, replyPrompt(msg.order, msg.order === "answer" ? msg.content : undefined), centerName);
        d.queue.submit(d.makeJob(input, "reply", () => {}));
        return;
      }
      case "center-info": {
        // center の居場所の知らせ（center の起動時・address の変化・聞き直しの答え）。動いている worker の tracker は次の繋ぎ直しから新しい候補を使う。答えない
        if (centerName !== undefined) {
          d.centers?.set(centerName, msg.center);
          void d.catalog?.queryCenter(centerName, "center-info（Center の再接続）").catch((e: unknown) => d.log(`カタログの照会でエラー: ${e instanceof Error ? e.message : String(e)}`));
        } else d.log(`center-info を覚えない（送り主の名前が無い）: from=${from}`);
        return;
      }
      case "catalog-sync": {
        if (centerName === undefined || d.catalog === undefined) {
          d.log(`catalog-sync を受けない: from=${from}`);
          return;
        }
        await d.catalog.onNotice(centerName, msg);
        return;
      }
      case "catalog-response": {
        if (centerName === undefined || d.catalog === undefined) {
          d.log(`catalog-response を受けない: from=${from}`);
          return;
        }
        await d.catalog.onResponse(centerName, msg);
        return;
      }
      case "server-info": {
        if (!SERVER_VERSION_PATTERN.test(d.serverVersion)) {
          d.log(`server-info に答えられない（版が x.y.z でない）: ${d.serverVersion}`);
          return;
        }
        const body = {
          protocol: PROTOCOL_NAME,
          callType: "status",
          order: "server-info",
          version: d.serverVersion,
          ...(d.maxParallel !== undefined ? { maxParallel: d.maxParallel.state() } : {}),
          ...(d.capabilities !== undefined ? { workerCapabilities: d.capabilities() } : {}),
        };
        try {
          await d.replyToSender(sender, JSON.stringify(body));
          d.log(`返信: to=${sender} server-info version=${d.serverVersion}`);
        } catch (e) {
          d.log(`返信失敗: to=${sender} ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      case "max-parallel": {
        const value: unknown = msg.maxParallel;
        let reply: Record<string, unknown>;
        const base = { protocol: PROTOCOL_NAME, callType: "invoke", order: "max-parallel", requestId: msg.requestId };
        if (d.maxParallel === undefined) {
          reply = { ...base, ok: false, error: "この server は同時実行数を変えられない", maxParallel: { setting: null, default: DEFAULT_MAX_PARALLEL, effective: DEFAULT_MAX_PARALLEL } };
        } else if (value !== null && !isValidMaxParallel(value)) {
          reply = { ...base, ok: false, error: `maxParallel は 1〜${MAX_PARALLEL_LIMIT} の整数か null: ${ignoreText(JSON.stringify(value) ?? String(value)).slice(0, 40)}`, maxParallel: d.maxParallel.state() };
        } else {
          try {
            const state = await d.maxParallel.set(value);
            reply = { ...base, ok: true, maxParallel: state };
          } catch (e) {
            reply = { ...base, ok: false, error: `config.json を書けない: ${e instanceof Error ? e.message : String(e)}`, maxParallel: d.maxParallel.state() };
          }
        }
        d.log(`同時実行数の指示: from=${from} requestId=${ignoreText(msg.requestId).slice(0, 64)} ${reply.ok === true ? "ok" : `error=${String(reply.error)}`} ${JSON.stringify(reply.maxParallel)}`);
        try {
          await d.replyToSender(sender, JSON.stringify(reply));
        } catch (e) {
          d.log(`返信失敗: to=${sender} ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
    }
  };
  return { handle };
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
/** 知らせの文に入れる、本文の最初の 1 行（空の行は飛ばす。長ければ切る）。 */
export function firstLine(text: string, max = 80): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "") ?? "";
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}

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
  /** テスト用: 既定の準備（preparer を渡さない時）へ、隔離 HTTPS の CA を資格の窓口で渡す。本番は渡さない。 */
  catalogCredentials?: CatalogPreparerDeps["credentials"];
  /** Kuroco の利用側の入口（SDK）への設定の渡し方（#82。テストで差し替える。省略時は @kuroco/runtime の kuroco へ設定する）。 */
  configureKuroco?: (policy: KurocoSdkPolicy) => void;
  /** ready になった成果物の SDK の台帳への配置（#82。テストで差し替える。省略時は @kuroco/runtime の kuroco へ配置する。configureKuroco を差し替えた時は、これも渡さない限り配置しない）。 */
  placeKurocoAgents?: KurocoAgentPlacer["place"];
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

/** Kuroco の SDK の置き場（workspace の下。管理用 manifest と配置したエージェント。準備側の plugin-store とは別）。 */
export const KUROCO_SDK_DIR = "kuroco-sdk";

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
  // Kuroco の利用側の入口（SDK）へ、この Server の置き場と許す配布元を設定する（#82）。設定だけで、通信も dir の作成もしない。
  // 許す配布元は、聞かれた時点のカタログのコピーの source の origin。資格は渡さない。
  const kurocoSdkRoot = join(resolve(config.workspace), KUROCO_SDK_DIR);
  (deps.configureKuroco ?? configureKurocoSdk)({
    manifestPath: join(kurocoSdkRoot, "agents.json"),
    agentsDir: join(kurocoSdkRoot, "agents"),
    allowedOrigins: () => (catalogStore.get()?.body.plugins ?? []).flatMap((e) => (isCatalogEntry(e) ? [e.source.url] : [])),
    logger: { warn: (m: string) => log(`kuroco: ${m}`) },
  });
  let catalogRawSend: ((...a: Parameters<typeof client.send>) => ReturnType<typeof client.send>) | undefined;
  // 準備が ready になった成果物を SDK の台帳へ配置する（#82）。SDK の設定を差し替えた時（テスト）は、未設定の本物へ置かない。失敗は記録だけ。
  const placeAgents = deps.placeKurocoAgents ?? (deps.configureKuroco === undefined ? createKurocoAgentPlacer().place : undefined);
  const onCatalogReady = ({ entry, artifact }: CatalogReady): void => {
    if (placeAgents === undefined) return;
    void placeReadyKurocoArtifact({ pluginId: entry.pluginId, pluginVersion: entry.pluginVersion, sourceUrl: entry.source.url, archive: artifact.artifactId, sha256: artifact.sha256 }, placeAgents, log);
  };
  const catalogPreparer = deps.preparer ?? createCatalogPreparer({ storeDir: pluginStoreRoot(config.workspace), log, onReady: onCatalogReady, ...(deps.catalogCredentials !== undefined ? { credentials: deps.catalogCredentials } : {}) });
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
    // version 2 の launch の照合（2.6.0）: カタログの写しに在るその plugin の版と、写しの revision。写しが無い・項目が無い時は undefined（worker は起こさずに断る）
    adopted: (pluginId) => adoptedFromCopy(catalogStore.get(), pluginId),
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
