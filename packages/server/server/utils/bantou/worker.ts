import type { ChildProcess } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { centerWsUrls, type AgentSelection, type CenterEndpoint, type SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { killGroup, type RunMode } from "./claude";
import { stripNpxEnv } from "./child-env";
import type { AgentHandle, McpServerDef, RunResult } from "@agent-hand/bantou-agent-bridge/runtime";
import type { AgentHost } from "./agents";
import type { Config } from "./config";
import { buildExtraMcp } from "./extra-mcp";
import { WORKER_ID_HEADER } from "./mcp";
import { jsonlFile } from "./paths";
import { WORKER_GUIDE } from "./prompts";
import { WORKER_SCHEMA_JSON, interpretAgentResult, interpretClaudeResult, type CapMessage, type CapReport } from "./result";
import { stateStore, type WorkerHit, type WorkerState } from "./state";
import { createTracker, type Tracker, type TrackerOptions } from "./tracker";
import type { Job } from "./queue";
import { WORKER_MARK_ENV, type RunningBookWriter } from "./running";

/** 止める時、SIGTERM の後に SIGKILL を送るまでの猶予（ms）。 */
export const STOP_GRACE_MS = 3000;

/** worker の起動で server が必ず許可に足す道具（bantou の MCP）。 */
export const SERVER_ALLOWED_TOOLS: readonly string[] = ["mcp__bantou__bash", "mcp__bantou__prepare_workspace"];

/** worker の起動で server が必ず禁止に足す道具。作業の環境は mcp__bantou__prepare_workspace で用意する（Bash の command の形での照合）。 */
export const SERVER_DISALLOWED_TOOLS: readonly string[] = ["Bash(git clone:*)"];

/**
 * Claude 以外の plugin（Codex）は許可を server 単位（`mcp__<server>`）でしか受けない（道具ごと・`*` の指定は断られる）。
 * Server が付ける接続の許可を、同じ server の範囲の `mcp__<server>` にする。許す server は Claude の worker と同じで、広げない。
 */
export function toServerLevelTools(tools: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tools) {
    const m = /^mcp__([^_](?:[^_]|_(?!_))*)(?:__.*)?$/.exec(t);
    const v = m ? `mcp__${m[1]}` : t;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** worker の log の file へ書く列に溜められる文字列の上限（byte）。遅い・止まった disk で増え続けないため。越えた分は捨てる（file の log だけ。結果・報告・tracker は減らさない）。 */
export const LOG_PENDING_MAX_BYTES = 4 * 1024 * 1024;

/** worker の終わりで log の書き終わりを待つ上限（ms）。書き込みが止まっても worker の終わりはこの時間で進む。 */
export const LOG_DRAIN_LIMIT_MS = 5000;

export interface WorkerDeps {
  /** log の file へ 1 行追記する処理（テストで差し替える）。省略時は appendFile。 */
  logWrite?: (file: string, text: string) => Promise<void>;
  /** log の溜まりの上限 byte / 終わりの待ちの上限 ms（テストで小さくする）。省略時は上の定数。 */
  logLimits?: { pendingMaxBytes?: number; drainLimitMs?: number };
  config: Config;
  /** plugin（Claude を含む）の registry と許可。launch / reply は全部この入口の plugin の worker で動かす。 */
  agents: AgentHost;
  /**
   * その plugin の、今 Server が採用している版と catalog の rev（Center から受けた写しの物。持ち主は daemon）。採用していなければ undefined。
   * version 2 の launch は、起こす前に selection の pluginVersion / catalogRevision とこれを突き合わせる。省略時は照合しない。
   */
  adopted?: (pluginId: string) => { pluginVersion: string; catalogRevision: number } | undefined;
  /** worker の bash 道具の URL（/mcp）。未起動なら undefined。 */
  mcpUrl: () => string | undefined;
  /** cap（parent-id の名前）へ、ふつうの agent-messenger の message を送る（delivery pull、meta 無し）。 */
  sendToCap: (to: string, body: CapMessage | CapReport) => Promise<void>;
  /**
   * center の居場所の覚え（center の名前ごとの最新の `center`）。tracker は繋ぐたびに get を引く。
   * reached = その center に繋がった / unreachable = 覚えている候補の全部に繋げなかった（daemon が center へ聞き直す）。省略時は覚え無し（launch の時の物だけ）。
   */
  centers?: {
    get(name: string): CenterEndpoint | undefined;
    reached?(name: string): void;
    unreachable?(name: string): void;
    /** その center の覚えが置き換わった時に fn を呼ぶ（動いている worker の tracker が、旧い宛先の接続を閉じて繋ぎ直す）。戻り値で外す。 */
    watch?(name: string, fn: () => void): () => void;
  };
  /** 動いている worker の記録（server が想定外に終わった時に cap へ知らせるため file に持つ）。省略時は持たない。 */
  running?: RunningBookWriter;
  /** cap への送信箱（結果は running の記録を消す前にここへ書く）。省略時は sendToCap で 1 回だけ送る。 */
  outbox?: { enqueue(o: { id: string; to: string; worker_id: string; body: Record<string, unknown>; question_id?: string }): Promise<void>; flush(): Promise<void>; cancelQuestion?(workerId: string): Promise<number> };
  /** 終わった worker の「結果を送信箱に書く・running の記録を消す」の途中の物（daemon の stop が、これが空になるまで待つ）。省略時は持たない。 */
  settling?: Set<Promise<void>>;
  /** tracker の作り方（テストで差し替える）。 */
  makeTracker?: (o: TrackerOptions) => Tracker;
  log: (msg: string) => void;
}

export interface WorkerRunInput {
  workerId: string;
  /** worker の dir（<workspace>/<cap の名前>/<worker の id>/。claude の cwd。server はこの中に何も置かない）。記録は cap の state.json、claude の出力は cap の jsonl/ に置く。 */
  dir: string;
  parentId: string;
  ws: string;
  /** 起こした center の名前（launch の送り主。reply の起こし直しでは state の物、無ければ reply の送り主）。 */
  centerName?: string;
  /** launch の center（その時点の居場所）。覚えが無い時の候補。 */
  center?: CenterEndpoint;
  /** launch の schema。openspecUrl が在る時だけ worker の openspec に渡る。 */
  schema?: SchemaDiscovery;
  /** 省略されたら --model を付けない。 */
  model?: string;
  /** launch の workerArgs（claude の extraArgs の後ろに付ける）。reply の起こし直しでは state の物。省略されたら付けない。 */
  workerArgs?: string[];
  /** 2.5.0: この worker の agent と model（launch の agentSelection。reply の起こし直しでは記録の物）。無ければ今までの Claude の経路（model / workerArgs）。 */
  agentSelection?: AgentSelection;
  /** launch の requestId（version 2 の launch。reply の起こし直しでは記録の物）。同じ cap の同じ requestId の launch は 1 回だけ起こす。無ければ今まで通り。 */
  requestId?: string;
  /** 再開に使う provider の会話の id（plugin の worker。state の物）。 */
  providerSessionId?: string;
  mode: RunMode;
  /** new はこの id で作る。resume はこの id を --resume する。 */
  sessionId: string;
  prompt: string;
}

/** process group が無くなるまで待つ（上限 ms）。中止の後、子が終わるまで queue の枠を返さないため（SIGTERM → 猶予 → SIGKILL の最後まで）。 */
async function groupGone(pid: number, limitMs: number): Promise<void> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    try { process.kill(-pid, 0); } catch { return; }
    await new Promise<void>((r) => setTimeout(r, 50));
  }
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** worker 1 回分の実行（起こす → 最後の result を読む → cap へ返す）を queue の Job にする。 */
export function createWorkerJob(deps: WorkerDeps, input: WorkerRunInput, kind: "launch" | "reply", onSettled?: () => void): Job {
  const { config, log } = deps;
  const makeTracker = deps.makeTracker ?? createTracker;
  const states = stateStore(config.workspace, log);
  let aborted = false;
  let child: Pick<ChildProcess, "pid" | "kill"> | undefined;
  const agentAbort = new AbortController();
  let runStartedAt = new Date().toISOString();

  const abort = (): void => {
    aborted = true;
    agentAbort.abort();
    const c = child;
    if (c === undefined) return;
    try {
      killGroup(c, "SIGTERM");
    } catch (e) {
      log(`worker を止められない: worker_id=${input.workerId} ${errMsg(e)}`);
    }
    const t = setTimeout(() => {
      try {
        killGroup(c, "SIGKILL");
      } catch {
        // すでに終わっている
      }
    }, STOP_GRACE_MS);
    t.unref?.();
  };

  // center の居場所: 覚えている最新の物（launch・center-info で置き換わる）→ この worker の launch の時の物 → 無ければ ws 1 個（旧い center）
  const centerName = input.centerName;
  const centerNow = (): CenterEndpoint | undefined => (centerName !== undefined ? deps.centers?.get(centerName) : undefined) ?? input.center;
  /** tracker（ws）は 1 本だけ。launch は queue に入った時に開き、起きた後もそのまま使う。 */
  let tracker: Tracker | undefined;
  let unwatch: (() => void) | undefined;
  const ensureTracker = (): Tracker => {
    if (tracker !== undefined) return tracker;
    const t = makeTracker({
      parentId: input.parentId,
      ws: input.ws,
      urls: () => {
        const c = centerNow();
        return c !== undefined ? centerWsUrls(c) : [];
      },
      onOpen: () => {
        if (centerName !== undefined) deps.centers?.reached?.(centerName);
      },
      // 聞き直すのは `center` を知らせてくる center（2.1.0）だけ。ws 1 個の旧い center には聞かない
      onUnreachable: () => {
        if (centerName !== undefined && centerNow() !== undefined) deps.centers?.unreachable?.(centerName);
      },
      log,
    });
    tracker = t;
    unwatch = centerName !== undefined ? deps.centers?.watch?.(centerName, () => t.refresh()) : undefined;
    return t;
  };
  const closeTracker = (): void => {
    unwatch?.();
    unwatch = undefined;
    tracker?.close();
  };

  /** plugin の worker を 1 回動かし、終端の結果を返す。例外は crashed の結果にする（呼ぶ側は結果を 1 回だけ送る）。 */
  const runPlugin = async (plug: string, mcpServers: McpServerDef[], modelValue: string | undefined, extraAllowed: string[] = []): Promise<RunResult> => {
    const isClaude = plug === "claude";
    const agents = deps.agents;
    const logFile = jsonlFile(dirname(input.dir), input.workerId);
    let handle: AgentHandle | undefined;
    let end: RunResult | undefined;
    // 中止の後も、子が終わるまで queue の枠を返さない（共有の入口は中止で events をすぐ閉じるため、子の終わりを onExit で待つ）
    let spawnedPid: number | undefined;
    // 1 行ずつ前の書き込みの後に書く（並行の appendFile は順が入れ替わる）。終わる前に待つ（上限の時間まで）
    const write = deps.logWrite ?? ((f: string, t: string) => appendFile(f, t));
    const pendingMax = deps.logLimits?.pendingMaxBytes ?? LOG_PENDING_MAX_BYTES;
    const drainLimit = deps.logLimits?.drainLimitMs ?? LOG_DRAIN_LIMIT_MS;
    let logChain: Promise<void> = Promise.resolve();
    let pendingBytes = 0;
    let droppedLines = 0;
    const rawLog = (l: string): void => {
      const text = l.endsWith("\n") ? l : `${l}\n`;
      const n = Buffer.byteLength(text);
      // 溜まりが上限を越える分は file へ書かずに捨てる（tracker・結果には影響しない）
      if (pendingBytes + n > pendingMax) { droppedLines++; return; }
      pendingBytes += n;
      logChain = logChain.then(() => write(logFile, text)).catch(() => {}).then(() => { pendingBytes -= n; });
    };
    /** 書き終わりを上限の時間まで待つ。捨てた行が在れば、その数を 1 行だけ log に残す。 */
    const drainLog = async (): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([logChain.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), drainLimit); })]);
      clearTimeout(timer);
      if (droppedLines > 0) {
        log(`worker の log の溜まりが上限を越えた: worker_id=${input.workerId} 捨てた行=${droppedLines}`);
        const note = `# ${droppedLines} 行を捨てた（log の書き込みが遅く、溜まりが ${pendingMax} byte を越えた）\n`;
        if (!timedOut) await Promise.race([write(logFile, note).catch(() => {}), new Promise<void>((r) => { setTimeout(r, drainLimit); })]);
      }
    };
    try {
      // Claude の log の先頭行（今までは runClaude が書いていた）。plugin の生の行より前に Server が書く
      if (isClaude) {
        await mkdir(dirname(logFile), { recursive: true }).catch(() => {});
        await appendFile(logFile, `# ${new Date().toISOString()} mode=${input.mode} session=${input.sessionId}\n`).catch(() => {});
      }
      // in-process（transport: "sdk" = Kuroco 経由）の agent は Server の process の環境をそのまま持つ。process.env・worker の印は Options へ写さず、config の明示分だけ渡す（空なら plugin 側で省かれる）
      let inProcess = false;
      try { inProcess = agents.registry.manifest(plug).transport === "sdk"; } catch { /* 無い id は下の create が投げる */ }
      const strEnv = (o: Record<string, unknown>): Record<string, string> => Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => typeof e[1] === "string"));
      const workerEnv = inProcess ? strEnv({ ...config.session.env }) : strEnv({ ...stripNpxEnv(process.env), ...config.session.env, [WORKER_MARK_ENV]: input.workerId });
      const inst = agents.registry.create(plug, agents.deps);
      handle = inst.start(
        {
          mode: "worker",
          cwd: input.dir,
          profileRef: "default",
          modelValue: modelValue ?? null,
          env: workerEnv,
          instructions: WORKER_GUIDE,
          mcpServers,
          outputSchema: JSON.parse(WORKER_SCHEMA_JSON) as Record<string, unknown>,
          permissionPolicy: {
            mode: config.session.permissionMode,
            allowedTools: [...config.session.allowedTools, ...(isClaude ? [...SERVER_ALLOWED_TOOLS, ...extraAllowed] : toServerLevelTools([...SERVER_ALLOWED_TOOLS, ...extraAllowed]))],
            disallowedTools: [...config.session.disallowedTools, ...SERVER_DISALLOWED_TOOLS],
            sandbox: config.session.capBashSandbox,
          },
          ...(input.mode === "resume" ? { resumeRef: input.providerSessionId ?? input.sessionId } : isClaude ? { newSessionId: input.sessionId } : {}),
          ...(isClaude ? { providerOptions: { claude: { extraArgs: config.session.extraArgs, ...(input.workerArgs !== undefined ? { workerArgs: input.workerArgs } : {}) } } } : {}),
          timeoutMs: config.session.timeoutMs,
          hooks: {
            onSpawn: (p) => {
              spawnedPid = p.pid;
              // Claude の中止は plugin が SIGTERM → 猶予 → SIGKILL で行う（二重に送らない）。pid の記録だけ持つ
              if (!isClaude) child = { pid: p.pid, kill: (sig) => { try { process.kill(p.pid, sig ?? "SIGTERM"); return true; } catch { return false; } } };
              deps.running?.setPid(input.workerId, p.pid);
              if (aborted) abort();
            },
            onRawLine: (l) => {
              tracker?.touch();
              rawLog(l);
            },
          },
          input: { text: input.prompt },
        },
        agentAbort.signal,
      );
      for await (const ev of handle.events) {
        if (ev.kind === "run_end") { end = ev.result; break; }
        tracker?.touch();
      }
    } catch (e) {
      end = { outcome: "error", error: { code: "crashed", message: errMsg(e) } };
    } finally {
      await handle?.close().catch(() => {});
      await drainLog();
      if (isClaude && aborted && spawnedPid !== undefined) await groupGone(spawnedPid, STOP_GRACE_MS + 7000);
    }
    return end ?? { outcome: aborted ? "cancelled" : "error", ...(aborted ? {} : { error: { code: "crashed" as const, message: "終端が無かった" } }) };
  };

  const start = async (): Promise<void> => {
    if (aborted) {
      closeTracker();
      return onSettled?.();
    }
    // 記録は await の前に同期で足す（起こし始めてから記録までの間に server が落ちても、次の起動で知らせられる）
    const startedAt = new Date().toISOString();
    runStartedAt = startedAt;
    // 答え（reply の起こし直し）が来た: 同じ worker の前の質問は、まだ届いていなくても届けない
    if (kind === "reply") void deps.outbox?.cancelQuestion?.(input.workerId).catch(() => {});
    deps.running?.add({ parent_id: input.parentId, worker_id: input.workerId, ...(centerName !== undefined ? { sender: centerName } : {}), started_at: startedAt });
    let state: WorkerState | undefined;
    // 終わった（claude が返った・実行に失敗した）後の、結果の書き込みと記録の消しを、daemon の stop が待てるようにする
    let settled: (() => void) | undefined;
    const beginSettle = (): void => {
      if (settled !== undefined || deps.settling === undefined) return;
      const set = deps.settling;
      let p!: Promise<void>;
      p = new Promise<void>((r) => {
        settled = () => {
          set.delete(p);
          r();
        };
      });
      set.add(p);
    };
    try {
      // 同じ requestId の launch を別の worker が既に受けている（稼働済み・終了済み・再起動をまたいだ再送）: 起こさない。report も送らない（先の worker の結果が 1 回だけ届く）
      if (kind === "launch" && input.requestId !== undefined) {
        const dup = (await states.list(input.parentId)).find((st) => st.request_id === input.requestId && st.worker_id !== input.workerId);
        if (dup !== undefined) {
          log(`同じ requestId の launch は起こさない: worker_id=${input.workerId} parent_id=${input.parentId} 先の worker_id=${dup.worker_id}`);
          return;
        }
      }
      // tracker の用意も try の中（例外でも finally で記録を消す）
      const tracker = ensureTracker();
      tracker.setWaiting(false);
      // plugin の指定（2.5.0）: 許可・使えるか・model を、worker を起こす前に確かめる。通らなければ、起こさずに理由つきの failed を 1 回だけ返す
      let modelValue: string | undefined = input.model;
      const selection = input.agentSelection;
      const plug = selection?.pluginId;
      if (plug !== undefined && selection !== undefined) {
        const chk = deps.agents.check(plug, kind === "launch" ? selection.modelId : undefined, { requireModel: kind === "launch" });
        if (!chk.ok) {
          log(`plugin の launch / reply を断る: worker_id=${input.workerId} plugin=${plug} kind=${kind}`);
          // 失敗の知らせも他の経路と同じく、server の停止の待ち（settling）に入れる
          beginSettle();
          // 2.6.1: version 2 の選択の launch の断りは、元の requestId を常に載せる。refusal-reason は code の意味が確定する時だけ載せる（model_unknown が退役か、catalog_unavailable が取得失敗かは、この server では判別できないので載せない）。version 1・reply・requestId 無しは従来のまま
          const reqId = kind === "launch" && selection.version === 2 && input.requestId !== undefined && input.requestId !== "" ? input.requestId : undefined;
          const reason = chk.code === "auth_missing" ? "auth-missing" as const
            : chk.code === "probing" ? "preparing" as const
            // not_allowed は agents.allowed に無いだけで、明示の無効化か許可の範囲外かを区別できないので refusal-reason を載せない（request-id と content だけ。disabled は明示の無効化を確認できた時だけ）
            : chk.code === "unknown" ? "unsupported" as const
            : undefined;
          if (!aborted) await send({ status: "failed", ...(reqId !== undefined ? { "request-id": reqId, ...(reason !== undefined ? { "refusal-reason": reason } : {}) } : {}), content: `worker を起こさなかった（unavailable-plugin）: ${chk.message}` });
          return;
        }
        if (chk.modelValue !== undefined) modelValue = chk.modelValue;
        // version 2 の launch: 選ばれた版 / rev が、今の採用版 / rev と同じ時だけ起こす（違う版で黙って動かさない）。reply の起こし直しは記録の版のまま動かすので照合しない
        if (kind === "launch" && selection.version === 2 && deps.adopted !== undefined) {
          const now = deps.adopted(plug);
          if (now === undefined || now.pluginVersion !== selection.pluginVersion || now.catalogRevision !== selection.catalogRevision) {
            log(`版 / rev が合わない launch を断る: worker_id=${input.workerId} plugin=${plug} 指定=${selection.pluginVersion}@${selection.catalogRevision} 採用=${now === undefined ? "無し" : `${now.pluginVersion}@${now.catalogRevision}`}`);
            beginSettle();
            if (!aborted) await send({ status: "failed", ...(input.requestId !== undefined && input.requestId !== "" ? { "request-id": input.requestId, "refusal-reason": "revision-unmatched" as const } : {}), content: `worker を起こさなかった（revision-unmatched）: plugin ${plug} の指定 ${selection.pluginVersion}（rev ${selection.catalogRevision}）は、今の採用版${now === undefined ? "に無い" : ` ${now.pluginVersion}（rev ${now.catalogRevision}）と違う`}` });
            return;
          }
        }
      }
      state = {
        worker_id: input.workerId,
        session_id: input.sessionId,
        parent_id: input.parentId,
        ws: input.ws,
        ...(centerName !== undefined ? { center_name: centerName } : {}),
        ...(centerNow() !== undefined ? { center: centerNow() } : {}),
        ...(input.schema !== undefined ? { schema: input.schema } : {}),
        model: modelValue,
        ...(input.workerArgs !== undefined ? { worker_args: input.workerArgs } : {}),
        ...(selection !== undefined ? { agent_selection: selection } : {}),
        ...(input.requestId !== undefined ? { request_id: input.requestId } : {}),
        ...(input.providerSessionId !== undefined ? { provider_session_id: input.providerSessionId } : {}),
        last_started_at: startedAt,
        last_finished_at: null,
      };
      await mkdir(input.dir, { recursive: true });
      await states.put(state);
      const url = deps.mcpUrl();
      if (!url) throw new Error("mcp が未起動");
      const extra = buildExtraMcp(config.extraMcp ?? {}, "worker", log);
      // schema（launch）と openspecUrl（config）が両方在る時だけ openspec を足す。openspec-mcp には接続 URL の query `schemaSource`（schema の url）で渡す（openspec-mcp 10.0.0）。x-schema-discovery の header は付けない。値は log に出さない
      const openspec = config.openspecUrl !== undefined && input.schema !== undefined;
      const openspecUrl = openspec ? withSchemaSource(config.openspecUrl!, input.schema!.url) : undefined;
      const mcpServers = {
        bantou: { type: "http", url, headers: { [WORKER_ID_HEADER]: input.workerId } },
        ...extra.servers,
        ...(openspec ? { openspec: { type: "http", url: openspecUrl } } : {}),
      };
      // MCP の定義と指示文は file にせず、起動の引数で直接渡す（worker の dir に何も置かない）。
      // extraMcp の env に値が書いてあれば、その値も引数に出て ps で読める（利用者の決定 D9 で受け入れ済み）
      const mcpConfig = JSON.stringify({ mcpServers });
      if (aborted) return;
      // 共有の入口（registry）が在れば、Claude も plugin の worker で動かす。無い時（test の差し替え）は今の runner
      {
        const route = plug ?? "claude";
        const isClaude = route === "claude";
        const mcpDefs: McpServerDef[] = [
          { name: "bantou", type: "http", url, headers: { [WORKER_ID_HEADER]: input.workerId } },
          ...Object.entries(extra.servers).map(([name, d]): McpServerDef => ({ name, type: "stdio", command: d.command, args: d.args, ...(d.env ? { env: d.env } : {}) })),
          ...(openspec ? ([{ name: "openspec", type: "http", url: openspecUrl! }] as McpServerDef[]) : []),
        ];
        log(`${route} 起動: kind=${kind} worker_id=${input.workerId} parent_id=${input.parentId} session=${input.sessionId} cwd=${input.dir}`);
        const pr = await runPlugin(route, mcpDefs, modelValue, [...extra.allowedTools, ...(openspec ? ["mcp__openspec__*"] : [])]);
        child = undefined;
        beginSettle();
        // Claude は前の版が読む session_id に書く（plugin 用の provider_session_id・plugin_id は Claude の分には足さない）
        state = { ...state, ...(isClaude ? (pr.providerSessionId !== undefined ? { session_id: pr.providerSessionId } : {}) : (pr.providerSessionId !== undefined ? { provider_session_id: pr.providerSessionId } : {})), last_finished_at: new Date().toISOString() };
        await states.put(state).catch((e: unknown) => log(`state を書けない: worker_id=${input.workerId} ${errMsg(e)}`));
        if (aborted) {
          log(`stop で止めた worker の結果は cap へ送らない: worker_id=${input.workerId} parent_id=${input.parentId}`);
          return;
        }
        const sid = isClaude ? (pr.providerSessionId ?? input.sessionId) : input.sessionId;
        // pluginId の無い launch（Claude）の文は interpretClaudeResult の 1 か所にある
        await send(plug !== undefined ? interpretAgentResult(pr, sid) : interpretClaudeResult(pr, sid));
        return;
      }
    } catch (e) {
      beginSettle();
      log(`worker の実行に失敗: worker_id=${input.workerId} ${errMsg(e)}`);
      if (!aborted) await send({ status: "failed", content: `server が worker を起こせなかった: ${errMsg(e)}` });
    } finally {
      try {
        deps.running?.remove(input.workerId);
        closeTracker();
        onSettled?.();
      } finally {
        settled?.();
      }
    }
  };

  const send = async (body: CapMessage | CapReport): Promise<void> => {
    const box = deps.outbox;
    if (box !== undefined) {
      // 固定の id（worker_id と起動時刻）。送り直しでも変わらない。今の項目は変えず、report-id と worker-id を足す
      const reportId = `r-${input.workerId}-${Date.parse(runStartedAt)}`;
      try {
        await box.enqueue({ id: reportId, to: input.parentId, worker_id: input.workerId, body: { ...body, "report-id": reportId, "worker-id": input.workerId }, ...("session-id" in body ? { question_id: input.workerId } : {}) });
        log(`cap への返信を送信箱に置いた: to=${input.parentId} worker_id=${input.workerId} report-id=${reportId} ${"session-id" in body ? "message" : "report"} status=${body.status}`);
        void box.flush().catch(() => {});
        return;
      } catch (e) {
        log(`送信箱に置けない（直接送る）: worker_id=${input.workerId} ${errMsg(e)}`);
      }
    }
    try {
      await deps.sendToCap(input.parentId, body);
      log(`cap へ返信: to=${input.parentId} worker_id=${input.workerId} ${"session-id" in body ? "message" : "report"} status=${body.status}`);
    } catch (e) {
      log(`cap へ返信できない: to=${input.parentId} worker_id=${input.workerId} ${errMsg(e)}`);
    }
  };

  return {
    kind,
    parentId: input.parentId,
    workerId: input.workerId,
    input,
    start,
    abort,
    queuedAt: new Date().toISOString(),
    // launch・reply の起こし直しは queue に入った時点で ws を開き、待っている間も間隔ごとに書く（center に作業中と見せる）
    queued: () => {
      ensureTracker().setWaiting(true);
    },
    // 待ちのまま server が止まる: ws を閉じる（job は file に持って次の起動で続ける）
    release: () => {
      closeTracker();
    },
    cancelled: () => {
      closeTracker();
      onSettled?.();
    },
  };
}

/**
 * cap の state.json の記録から reply の起こし直しの入力を作る。center の名前は記録の物。旧い版が書いた記録（center の名前が無い）は、reply の送り主（sender）を center の名前として使う
 * （その center の居場所を覚えていれば新しい候補で繋ぐ。覚えが無ければ記録の ws 1 個）。
 */
export function resumeInput(hit: WorkerHit, prompt: string, sender?: string): WorkerRunInput {
  const st = hit.state;
  const centerName = st.center_name ?? (sender !== undefined && sender.length > 0 ? sender : undefined);
  return {
    workerId: st.worker_id,
    dir: hit.dir,
    parentId: hit.capName,
    ws: st.ws,
    ...(centerName !== undefined ? { centerName } : {}),
    ...(st.center !== undefined ? { center: st.center } : {}),
    ...(st.schema !== undefined ? { schema: st.schema } : {}),
    ...(st.model !== undefined ? { model: st.model } : {}),
    // 起こし直しでも launch の時の workerArgs を付ける（launch の後に画面の値を変えても、その worker の引数は変えない）
    ...(st.worker_args !== undefined ? { workerArgs: st.worker_args } : {}),
    ...(st.agent_selection !== undefined ? { agentSelection: st.agent_selection } : {}),
    // 起こし直しでも記録の requestId を持ち回る（state は起こす度に入力から書き直すため、落とすと二重起動の照合が効かなくなる）
    ...(st.request_id !== undefined ? { requestId: st.request_id } : {}),
    ...(st.provider_session_id !== undefined ? { providerSessionId: st.provider_session_id } : {}),
    mode: "resume",
    sessionId: st.session_id,
    prompt,
  };
}

/** openspec-mcp の接続 URL に `schemaSource`（schema を出す MCP server の URL）を query で付ける。値全体は URLSearchParams が符号化する */
function withSchemaSource(openspecUrl: string, schemaUrl: string): string {
  const u = new URL(openspecUrl);
  u.searchParams.set("schemaSource", schemaUrl);
  return u.toString();
}
