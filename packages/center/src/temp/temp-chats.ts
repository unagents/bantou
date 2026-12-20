/**
 * 一時チャット（sub）の結線。registry（寿命）・supervisor（claude の process）・hub・ask-broker・send_to_main を 1 つに束ねる。
 * sessions.ts が持ち、graphql の resolver が `sessions.temp` 経由で使う。main の会話の記録（rec・hub の main の鍵）には触らない。
 */
import type { AskBroker } from "../conversation/ask-broker.js";
import { removeTempClaudeFiles } from "./temp-files.js";
import { createAskBroker } from "../conversation/ask-broker.js";
import type { BufferBudget } from "../conversation/buffer-budget.js";
import type { ConversationHub } from "../conversation/conversation-hub.js";
import type { ConversationSupervisor } from "../conversation/conversation-supervisor.js";
import { approvalBridge, createAgentConversation } from "../conversation/agent-conversation.js";
import { claudeInteractivePlugin, hostDeps } from "../agents/claude/conversation.js";
import { startClaudeStream } from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-driver";
import { createRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import type { InteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/claude/interactive";
import type { ProcessGuard } from "../conversation/process-guard.js";
import type { ClientRef } from "../conversation/types.js";
import type { NormalizedOutput } from "../conversation/normalize.js";
import { claudeStreamOptsFromArgs } from "../agents/claude/launch.js";
import { createSendToMain, type SendToMain, type SendToMainAskEvent, type SendToMainResolvedEvent } from "./send-to-main.js";
import { createTempRegistry, type TempClock, type TempOpenResult, type TempProcess, type TempRegistry, type TempRegistryDeps, type TempTraceStore } from "./temp-registry.js";
import { judgeTool, type GateOptions } from "./tool-gate.js";
import { psStartTime } from "./temp-ps.js";
import { buildTempLaunch, checkTempArgs } from "./temp-launch.js";
import { checkSandbox, claudeConfigDirFor, makeTempTmpDir, pinSettingsEnv, realPath, removeTempTmpDir, SANDBOX_EXEC, SANDBOX_NOTE, sandboxEnv, sandboxProfile, sandboxSupported, wrapInSandbox, recentDenials } from "./temp-sandbox.js";
import { judgeSlash, type SlashVerdict } from "./slash.js";
import { createTempRefs, pluginDirsOf, withPluginCopies, type TempRefs } from "./temp-refs.js";
import { redactTail } from "../agent-login.js";
import { parseClaudeVersion, runVersionLimited } from "../named-agents.js";
import { randomUUID } from "node:crypto";
import { mainOf, tempKey, type SendToMainResult, type TempChatInfo } from "./types.js";

export type TempMainSpec = { ok: true; command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string } | { ok: false; error: string };

export interface TempChatsDeps {
  hub: ConversationHub;
  budget: BufferBudget;
  /** main の起動 spec（役割 sub の token を env に入れた物。remote-control の conversationLaunch(name, key)）。 */
  launch(session: string, key: string): Promise<TempMainSpec>;
  /** sub の token を無効にする。 */
  revoke(key: string): void;
  /** 開けない理由（claude の会話の session で、動いているか）。開けるなら undefined。 */
  canOpen(session: string): string | undefined;
  /** main の会話へ発言を入れる（main の supervisor の送信）。 */
  mainSend(session: string, text: string, from: ClientRef): Promise<SendToMainResult>;
  /** 関門（POST /temp-gate）の URL（この center の loopback の port）。まだ待ち受けていなければ undefined（→ 起動を断る）。 */
  gateUrl?: () => string | undefined;
  /** 利用者の MCP の道具が読むだけか（readOnlyHint）。省略時は全部 ask。 */
  mcpReadOnly?: GateOptions["mcpReadOnly"];
  /** center の state dir。道具の判定（中は読めない）と、一時チャットの TMPDIR の置き場（macOS の sandbox では必須）。 */
  stateDir?: string;
  /** OS の壁（temp-sandbox.ts）。省略時はこの OS・/usr/bin/sandbox-exec（test で別の OS・無い実行 file の時を見る為）。 */
  sandbox?: { platform?: string; sandboxExec?: string };
  /** claude の設定 dir（~/.claude）。閉じる時の片付けの場所。省略時は CLAUDE_CONFIG_DIR か ~/.claude */
  claudeConfigDir?: string;
  claudePath?: string;
  /** 起動する claude の版（`<path> --version`）。分からなければ null（知らない版として扱う）。省略時は実際に走らせる。 */
  claudeVersion?: (path: string) => Promise<string | null>;
  /** 参照フォルダの plugin の写し（temp-refs.ts）。省略時は state dir の下。 */
  refs?: TempRefs;
  /** claude の initialize の答えを待つ上限（省略時は会話と同じ 30 秒）。 */
  initializeTimeoutMs?: number;
  prefixArgs?: string[];
  driverFactory?: InteractiveDeps["driverFactory"];
  env?: NodeJS.ProcessEnv;
  clock?: TempClock;
  trace?: TempTraceStore;
  max?: number;
  parkMs?: number;
  log?: (m: string) => void;
}

export interface TempConversation {
  supervisor: ConversationSupervisor;
  hub: ConversationHub;
  budget: BufferBudget;
  askBroker: AskBroker;
}

export interface TempChats {
  open(session: string): Promise<TempOpenResult>;
  close(session: string): Promise<void>;
  closeForMain(session: string, why: "main-stop" | "main-delete" | "main-resession"): Promise<void>;
  closeAll(): Promise<void>;
  get(session: string): TempChatInfo | undefined;
  /** 鍵（`<session>#temp`）の会話。無ければ undefined。 */
  conversationOf(key: string): TempConversation | undefined;
  /** 購読の増減（0 になると parked）。 */
  attach(key: string): void;
  detach(key: string): void;
  sendToMain: SendToMain;
  /** 鍵の send_to_main の待ち（pendingAsks に混ぜる）。 */
  pendingSendAsks(key: string): SendToMainAskEvent[];
  registry: TempRegistry;
  /** 鍵の会話へ送る発言が `/` で始まる時の可否（版が disableSkillShellExecution を知らなければ全部断る）。 */
  checkUserText(key: string, text: string): SlashVerdict;
  claudeSessionIds(): string[];
  /** center の起動の時に 1 回: 壁が使えるかを確かめ、参照フォルダを写しておき、結果を log に 1 行残す。投げない。 */
  selfCheck(pluginsRoot: string): Promise<void>;
}

const realClock: TempClock = {
  now: () => Date.now(),
  setTimer(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
  },
};

/** 一時チャットは main の lock file を使わない（鍵に置き場が無い）。process は registry が数える。 */
const noGuard: ProcessGuard = {
  claim: () => ({ ok: true, attach() {}, release() {} }),
  isRunning: () => false,
  readLock: () => null,
  reapStale: async () => "none",
};

const HANDLED_BOOL = new Set(["-p", "--verbose", "--include-partial-messages"]);
const HANDLED_VAL = new Set(["--input-format", "--output-format", "--permission-prompt-tool", "--permission-mode", "--model", "--append-system-prompt", "--plugin-dir", "--mcp-config", "--settings"]);

/** stream の起動の形（buildClaudeStreamArgs）で表せない引数（--session-id・--disallowedTools など）を、そのまま前置きの引数にする。 */
export function extraArgsOf(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (HANDLED_BOOL.has(a)) continue;
    if (HANDLED_VAL.has(a)) {
      i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** --mcp-config の bantou の header（X-Bantou-Session）を、一時チャットの鍵にする（窓口は鍵で役割を決める）。 */
export function withKeyHeader(args: string[], key: string): string[] {
  const i = args.indexOf("--mcp-config");
  if (i < 0 || args[i + 1] === undefined) return args;
  try {
    const c = JSON.parse(args[i + 1]) as { mcpServers?: Record<string, { headers?: Record<string, string> }> };
    const b = c.mcpServers?.bantou;
    if (b) b.headers = { ...(b.headers ?? {}), "X-Bantou-Session": key };
    const out = [...args];
    out[i + 1] = JSON.stringify(c);
    return out;
  } catch {
    return args;
  }
}

/** --append-system-prompt の終わりに 1 文足す。 */
export function withNote(args: string[], note: string): string[] {
  const i = args.indexOf("--append-system-prompt");
  if (i < 0 || args[i + 1] === undefined) return args;
  const out = [...args];
  out[i + 1] = `${args[i + 1]}\n${note}`;
  return out;
}

export function createTempChats(d: TempChatsDeps): TempChats {
  const log = d.log ?? (() => {});
  const convs = new Map<string, TempConversation>();
  const asks = new Map<string, string>(); // askId → key
  const versions = new Map<string, string | null>(); // key → 起動した claude の版
  const configDirs = new Map<string, string>(); // key → 起こした claude の設定 dir（片付けの場所）
  const refs = d.refs ?? (d.stateDir ? createTempRefs({ stateDir: d.stateDir, log }) : undefined);

  const sendToMain = createSendToMain({
    deliver: (session, text, from) => d.mainSend(session, text, from),
    publish: (key, ev) => {
      const at = Date.now();
      const sessionId = d.budget.peek(key)?.latest(1)[0]?.sessionId ?? "";
      if (ev.kind === "ask") {
        const a = ev as SendToMainAskEvent;
        asks.set(a.askId, key);
        d.hub.push(key, { type: "event", event: { kind: "ask", askId: a.askId, type: a.type, toolName: a.toolName, input: a.input, description: a.description, reason: null, at, sessionId } } as unknown as NormalizedOutput);
      } else {
        const r = ev as SendToMainResolvedEvent;
        d.hub.push(key, { type: "event", event: { kind: "ask_resolved", askId: r.askId, decision: r.resolution === "sent" ? "allow" : r.resolution === "declined" || r.resolution === "cancelled" ? "deny" : "cancelled", resolution: r.resolution, ...(r.queued !== undefined ? { queued: r.queued } : {}), by: r.by, at, sessionId } } as unknown as NormalizedOutput);
      }
    },
  });

  const spawn: TempRegistryDeps["spawn"] = async ({ session, key, claudeSessionId }) => {
    const spec = await d.launch(session, key);
    if (!spec.ok) {
      d.revoke(key);
      throw new Error(spec.error);
    }
    const token = spec.env.BANTOU_SESSION_TOKEN ?? "";
    const gateUrl = d.gateUrl?.();
    if (!gateUrl) {
      d.revoke(key);
      throw new Error("一時チャットの関門（center の口）が使えないので開けない");
    }
    const cmd = d.claudePath ?? spec.command;
    let claudeVersion: string | null = null;
    try {
      claudeVersion = await (d.claudeVersion ? d.claudeVersion(cmd) : runVersionLimited(cmd).then(parseClaudeVersion));
    } catch {
      claudeVersion = null;
    }
    versions.set(key, claudeVersion);
    const l = buildTempLaunch({ session, main: spec, subToken: token, claudeSessionId, gate: { url: gateUrl }, claudeVersion, wrapped: sandboxSupported(d.sandbox?.platform) });
    let args = withKeyHeader(l.args, key);
    // 参照フォルダの plugin は写しを渡す（遅い mount を claude に読ませない。initialize の答えがその分だけ遅れるため）
    const plugins = pluginDirsOf(args);
    if (refs && plugins.length > 0) {
      const p = await refs.prepare(plugins);
      args = withPluginCopies(args, p.map);
      if (p.stale.length > 0) log(`一時チャット: 参照フォルダの応答が遅いので前の写しを使う: session=${session} ${p.stale.join(", ")}`);
      if (p.dropped.length > 0) {
        log(`一時チャット: 参照フォルダの応答が遅いので読まずに開く: session=${session} ${p.dropped.join(", ")}`);
        args = withNote(args, `参照フォルダの skill・command・agent（${p.dropped.join(", ")}）は、置き場の応答が遅いので今回は読み込んでいない。`);
      }
    }
    const bad = checkTempArgs(args);
    if (bad.length > 0) {
      d.revoke(key);
      throw new Error(`一時チャットの起動の引数が安全でない: ${bad.join(", ")}`);
    }
    const env: NodeJS.ProcessEnv = { ...l.env, ...d.env };
    const configDir = d.claudeConfigDir ?? claudeConfigDirFor(env);
    configDirs.set(key, configDir);
    let launch = { command: d.claudePath ?? l.command, prefixArgs: d.prefixArgs ?? [], args };
    // 2 枚目の壁（macOS）: claude の process 全体を sandbox-exec で包む。用意できない時は開かない（素通しにしない）
    if (sandboxSupported(d.sandbox?.platform)) {
      try {
        if (!d.stateDir) throw new Error("center の state dir が分からない");
        const tmpDir = makeTempTmpDir(d.stateDir, claudeSessionId);
        const profile = sandboxProfile({ tmpDir, claudeConfigDir: realPath(configDir), claudeSessionId });
        const exec = d.sandbox?.sandboxExec ?? SANDBOX_EXEC;
        const why = await checkSandbox(profile, tmpDir, exec);
        if (why !== undefined) throw new Error(why);
        const senv = sandboxEnv(tmpDir);
        Object.assign(env, senv);
        const w = wrapInSandbox(profile, launch.command, exec);
        launch = { command: w.command, prefixArgs: [...w.prefixArgs, ...launch.prefixArgs], args: withNote(pinSettingsEnv(args, senv), SANDBOX_NOTE) };
      } catch (e) {
        d.revoke(key);
        throw new Error(`書き込みを止める仕組み（macOS の sandbox）を用意できないので開けない: ${(e as Error).message}`);
      }
    }
    const askBroker = createAskBroker({ session: key, hub: d.hub, log });
    let exitCb: (() => void) | undefined;
    let ended = false;
    let stderrTail = "";
    let spawnedPid: number | undefined;
    const stream = claudeStreamOptsFromArgs(launch.args);
    const reg = createRegistry([
      claudeInteractivePlugin({
        // 実行 file の存在は見ない（起動の失敗は spawn として返る。今までの一時チャットと同じ）
        resolveClaude: async () => launch.command,
        prefixArgs: [...launch.prefixArgs, ...extraArgsOf(launch.args)],
        // 起動の失敗の log に残す stderr の尻尾を driver から横取りする
        driverFactory: (o) => {
          const drv = (d.driverFactory ?? startClaudeStream)({ ...o, onStderr: (t) => { stderrTail = (stderrTail + t).slice(-4000); o.onStderr?.(t); } });
          spawnedPid = drv.pid;
          return drv;
        },
        maxRestarts: 0, // 会話の記録を書かないので --resume で戻せない
        ...(d.initializeTimeoutMs ? { initializeTimeoutMs: d.initializeTimeoutMs } : {}),
      }),
    ]);
    const sup = createAgentConversation({
      session: key,
      askBroker,
      guard: noGuard,
      hub: d.hub,
      budget: d.budget,
      // 道具の判定: allow / deny は画面に出さず答え、ask だけ AskBroker（画面）へ
      agent: () =>
        reg.create("claude", {
          ...hostDeps(log),
          approval: async (req) => {
            let p;
            try {
              p = judgeTool(req.toolName, req.input, { ...(d.mcpReadOnly ? { mcpReadOnly: d.mcpReadOnly } : {}), ...(d.stateDir ? { stateDir: d.stateDir } : {}), ...(l.cwd ? { cwd: l.cwd } : {}) });
            } catch (e) {
              return { decision: "deny", reason: `判定に失敗したので断る: ${(e as Error).message}` };
            }
            if (p.decision === "allow") return { decision: "allow" };
            if (p.decision === "deny") return { decision: "deny", reason: p.reason };
            return approvalBridge(askBroker, () => p.reason)(req);
          },
        }),
      request: {
        cwd: l.cwd,
        profileRef: "",
        modelValue: stream.model ?? null,
        env: Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string")),
        permissionPolicy: { mode: stream.permissionMode ?? "default" },
        providerOptions: {
          claude: {
            ...(stream.appendSystemPrompt ? { appendSystemPrompt: stream.appendSystemPrompt } : {}),
            ...(stream.pluginDirs ? { pluginDirs: stream.pluginDirs } : {}),
            mcpConfig: stream.mcpConfig ?? null,
            settings: stream.settings ?? null,
          },
        },
      },
      ...(d.initializeTimeoutMs ? { startTimeoutMs: d.initializeTimeoutMs } : {}),
      onStateChange: (state) => {
        if ((state === "stopped" || state === "failed") && !ended) {
          ended = true;
          exitCb?.();
        }
      },
      log,
    });
    convs.set(key, { supervisor: sup, hub: d.hub, budget: d.budget, askBroker });
    const t0 = Date.now();
    const starting = sup.start();
    const r = await starting;
    if (!r.ok) {
      convs.delete(key);
      d.revoke(key);
      const tail = redactTail(stderrTail, 2).slice(0, 300);
      log(`一時チャットの claude が準備を終えない: session=${session} 段=${r.reason} ${r.message === "start timed out" ? `${d.initializeTimeoutMs ?? 30_000}ms` : (r.message ?? "")} pid=${spawnedPid ?? "-"} ${((Date.now() - t0) / 1000).toFixed(1)}s stderr=${tail || "（無し）"}`);
      if (spawnedPid && launch.command === SANDBOX_EXEC) void recentDenials(spawnedPid).then((x) => log(`一時チャットの壁の拒否（原因とは限らない）: session=${session} pid=${spawnedPid} ${x.length} 種${x.length > 0 ? ` 最後: ${x.slice(-2).join(" | ")}` : ""}`));
      const timedOut = r.reason === "initialize" && (/^\d+ms$/.test(r.message ?? "") || r.message === "start timed out");
      const timeoutMs = d.initializeTimeoutMs ?? 30_000;
      const what = r.reason === "spawn" ? "claude を起動できません" : timedOut ? `claude が ${Math.round(timeoutMs / 1000)} 秒以内に準備を終えませんでした。少し待って開き直してください` : "claude が準備の途中で終わりました";
      throw new Error(`${what}${tail ? `（${tail}）` : ""}`);
    }
    const proc: TempProcess = {
      pid: sup.pid ?? 0,
      ...(sup.pid ? { startTime: psStartTime(sup.pid) } : {}),
      stop: async () => {
        ended = true;
        await sup.stop();
      },
      kill: () => void sup.stop().catch(() => {}),
      onExit: (cb) => {
        exitCb = cb;
        if (ended) cb();
      },
    };
    return proc;
  };

  const registry = createTempRegistry({
    spawn,
    cleanup: ({ key, claudeSessionId }) => {
      const configDir = configDirs.get(key) ?? d.claudeConfigDir;
      configDirs.delete(key);
      removeTempClaudeFiles(claudeSessionId, configDir ? { configDir } : { env: { ...process.env, ...d.env } });
      if (d.stateDir) removeTempTmpDir(d.stateDir, claudeSessionId);
      // process を止め（registry が済ませた）、token を無効にし、確認の待ち・許可の待ち・hub の buffer を捨てる
      const c = convs.get(key);
      convs.delete(key);
      c?.askBroker.cancelAll();
      sendToMain.closeKey(key);
      for (const [id, k] of asks) if (k === key) asks.delete(id);
      d.revoke(key);
      versions.delete(key);
      d.hub.remove(key);
      d.budget.remove(key);
    },
    clock: d.clock ?? realClock,
    ...(d.trace ? { trace: d.trace } : {}),
    ...(d.max !== undefined ? { max: d.max } : {}),
    ...(d.parkMs !== undefined ? { parkMs: d.parkMs } : {}),
    log,
  });

  return {
    async open(session) {
      const why = d.canOpen(session);
      if (why !== undefined) return { ok: false, reason: why };
      return registry.open(session);
    },
    close: (session) => registry.close(session),
    closeForMain: (session, why) => registry.closeForMain(session, why),
    closeAll: () => registry.closeAll(),
    get: (session) => registry.get(session),
    conversationOf(key) {
      const m = mainOf(key);
      if (m === undefined) return undefined;
      const i = registry.get(m);
      return i && i.state !== "closing" && i.state !== "closed" ? convs.get(key) : undefined;
    },
    attach: (key) => void registry.attach(key),
    detach: (key) => void registry.detach(key),
    sendToMain,
    pendingSendAsks: (key) => sendToMain.pending(key),
    registry,
    checkUserText: (key, text) => judgeSlash(text, versions.get(key)),
    claudeSessionIds: () => registry.claudeSessionIds(),
    async selfCheck(pluginsRoot) {
      const id = randomUUID();
      const t0 = Date.now();
      try {
        let wall = "無し（この OS は判定だけ）";
        if (sandboxSupported(d.sandbox?.platform)) {
          if (!d.stateDir) throw new Error("center の state dir が分からない");
          const tmpDir = makeTempTmpDir(d.stateDir, id);
          const why = await checkSandbox(sandboxProfile({ tmpDir, claudeConfigDir: realPath(d.claudeConfigDir ?? claudeConfigDirFor({ ...process.env, ...d.env })), claudeSessionId: id }), tmpDir, d.sandbox?.sandboxExec ?? SANDBOX_EXEC);
          if (why !== undefined) throw new Error(why);
          wall = "OK";
        }
        const p = await refs?.warm(pluginsRoot);
        const late = [...(p?.stale ?? []), ...(p?.dropped ?? [])];
        log(`一時チャットの準備: 壁 ${wall}・参照フォルダの写し ${p?.map.size ?? 0} 件${late.length > 0 ? `（応答が遅い: ${late.join(", ")}）` : ""} ${Date.now() - t0}ms`);
      } catch (e) {
        log(`一時チャットの準備: 開けない見込み: ${(e as Error).message}`);
      } finally {
        if (d.stateDir) removeTempTmpDir(d.stateDir, id);
      }
    },
  };
}

export { tempKey };
