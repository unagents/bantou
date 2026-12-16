/**
 * 一時チャット（sub）の結線。registry（寿命）・supervisor（claude の process）・hub・ask-broker・send_to_main を 1 つに束ねる。
 * sessions.ts が持ち、graphql の resolver が `sessions.temp` 経由で使う。main の会話の記録（rec・hub の main の鍵）には触らない。
 */
import type { AskBroker } from "../conversation/ask-broker.js";
import { removeTempClaudeFiles } from "./temp-files.js";
import { createAskBroker } from "../conversation/ask-broker.js";
import type { BufferBudget } from "../conversation/buffer-budget.js";
import type { ConversationHub } from "../conversation/conversation-hub.js";
import { createConversationSupervisor, type ConversationSupervisor, type ConversationSupervisorOptions } from "../conversation/conversation-supervisor.js";
import type { ProcessGuard } from "../conversation/process-guard.js";
import type { ClientRef } from "../conversation/types.js";
import type { NormalizedOutput } from "../conversation/normalize.js";
import { claudeStreamOptsFromArgs } from "../agents/claude/launch.js";
import { createSendToMain, type SendToMain, type SendToMainAskEvent, type SendToMainResolvedEvent } from "./send-to-main.js";
import { createTempRegistry, type TempClock, type TempOpenResult, type TempProcess, type TempRegistry, type TempRegistryDeps, type TempTraceStore } from "./temp-registry.js";
import { judgeTool, type GateOptions } from "./tool-gate.js";
import { psStartTime } from "./temp-ps.js";
import { buildTempLaunch, checkTempArgs } from "./temp-launch.js";
import { checkSandbox, claudeConfigDirFor, makeTempTmpDir, pinSettingsEnv, realPath, removeTempTmpDir, SANDBOX_EXEC, SANDBOX_NOTE, sandboxEnv, sandboxProfile, sandboxSupported, wrapInSandbox } from "./temp-sandbox.js";
import { judgeSlash, type SlashVerdict } from "./slash.js";
import { parseClaudeVersion, runVersionLimited } from "../named-agents.js";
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
  mainSend(session: string, text: string, from: ClientRef): SendToMainResult;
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
  prefixArgs?: string[];
  driverFactory?: ConversationSupervisorOptions["driverFactory"];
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
    const args = withKeyHeader(l.args, key);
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
    const sup = createConversationSupervisor({
      session: key,
      askBroker,
      // 道具の判定: allow / deny は画面に出さず答え、ask だけ AskBroker（画面）へ
      onCanUseTool: (req) => {
        const name = typeof req.request.tool_name === "string" ? req.request.tool_name : "";
        let p;
        try {
          p = judgeTool(name, req.request.input, { ...(d.mcpReadOnly ? { mcpReadOnly: d.mcpReadOnly } : {}), ...(d.stateDir ? { stateDir: d.stateDir } : {}), ...(l.cwd ? { cwd: l.cwd } : {}) });
        } catch (e) {
          return { ok: true, response: { behavior: "deny", message: `判定に失敗したので断る: ${(e as Error).message}` } };
        }
        if (p.decision === "allow") return { ok: true, response: { behavior: "allow", updatedInput: req.request.input ?? {} } };
        if (p.decision === "deny") return { ok: true, response: { behavior: "deny", message: p.reason } };
        return askBroker.onCanUseTool(req, { reason: p.reason });
      },
      guard: noGuard,
      hub: d.hub,
      budget: d.budget,
      claudePath: launch.command,
      cwd: l.cwd,
      env,
      stream: claudeStreamOptsFromArgs(launch.args),
      prefixArgs: [...launch.prefixArgs, ...extraArgsOf(launch.args)],
      ...(d.driverFactory ? { driverFactory: d.driverFactory } : {}),
      maxRestarts: 0, // 会話の記録を書かないので --resume で戻せない
      onStateChange: (state) => {
        if ((state === "stopped" || state === "failed") && !ended) {
          ended = true;
          exitCb?.();
        }
      },
      log,
    });
    convs.set(key, { supervisor: sup, hub: d.hub, budget: d.budget, askBroker });
    const r = await sup.start();
    if (!r.ok) {
      convs.delete(key);
      d.revoke(key);
      throw new Error(`${r.reason}${r.message ? ` ${r.message}` : ""}`);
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
  };
}

export { tempKey };
