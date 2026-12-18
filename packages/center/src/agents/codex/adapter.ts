/**
 * codex の部品を 1 つにまとめる（InteractiveAgentAdapter）。まだ registry には登録しない（本体の起動の組み替えが終わってから）。
 * hook を使わない。作業状態は端末の出力（OSC）と会話の記録だけから読む。
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { log as defaultLog } from "../../log.js";
import { canPassPromptAsArg } from "../../startup-prompt.js";
import type { AgentCapabilities, AgentHost, AgentSignals, InteractiveAgentAdapter, LaunchInput, NoticeResult } from "../types.js";
import { buildCodexLaunch, deliveredPrompt, guardPrompt } from "./launch.js";
import { codexSendText, createCodexEnqueueNotice, NOTICE_DELIVERY_TIMEOUT_MS } from "./notice.js";
import { resolveCodex } from "./path.js";
import { reapOrphans as reapProcs } from "../claude/reap.js";
import { createCodexQueueRunner } from "./queue.js";
import { codexCanResume } from "./resume.js";
import { createCodexSignals } from "./signals.js";

export const CODEX_CAPABILITIES: AgentCapabilities = {
  label: "Codex",
  remoteUrl: false,
  backgroundCount: true,
  outputStyle: false,
  instructions: "frozen-at-conversation-start",
  conversationId: "agent-assigned",
  messenger: "stand-in",
  centerModel: false,
  conversation: true,
  tempChat: false,
  modelExample: "gpt-5-codex、gpt-5",
  launchContext: "center",
  history: "self",
};

/** center の MCP 窓口のうち、codex に付けない物。bantou-messenger は center の身代わり（message_send・message_peers）と名前が重なる。 */
export const CODEX_EXCLUDED_MCP: readonly string[] = ["bantou-messenger"];

/**
 * 端末の codex の argv か（session の名前と完全一致）。起動の引数に center の MCP の header `X-Bantou-Session` の値として session 名が入る
 * （`http_headers={"X-Bantou-Session"="<名>"}`）。token 単位でなく header の対の完全一致で見る（foo と foobar を区別する）。`--no-daemon` を持つ codex だけ。
 */
export function matchesCodexSession(command: string, session: string): boolean {
  const tokens = command.split(/\s+/).filter((t) => t !== "");
  if (!tokens.includes("--no-daemon") || !tokens.some((t) => /(^|\/)codex(\.exe)?$/.test(t))) return false;
  return command.includes(`"X-Bantou-Session"="${session}"`);
}

export interface CodexAdapterDeps {
  resolve?: typeof resolveCodex;
  log?: (msg: string) => void;
  /** `codex queue` の時間の上限（ms）。 */
  queueTimeoutMs?: number;
  /** 知らせが届くのを待つ上限（ms）。 */
  noticeTimeoutMs?: number;
  /** `codex queue` の親の環境（test 用）。 */
  queueEnv?: NodeJS.ProcessEnv;
  /** 読み手の時計と読む間隔（test 用）。 */
  now?: () => number;
  intervalMs?: number;
}

export function createCodexAdapter(deps: CodexAdapterDeps = {}): InteractiveAgentAdapter {
  const log = deps.log ?? defaultLog;
  const resolve = deps.resolve ?? resolveCodex;
  /** 最後に確かめた実行 file（`codex queue` が使う）。 */
  let exePath = "codex";
  const runQueue = createCodexQueueRunner({ exe: () => exePath, log, ...(deps.queueTimeoutMs !== undefined ? { timeoutMs: deps.queueTimeoutMs } : {}), ...(deps.queueEnv ? { env: deps.queueEnv } : {}) });

  return {
    id: "codex",
    capabilities: CODEX_CAPABILITIES,

    /** 前の center が残した端末の codex（ppid===1・argv 完全一致・自分の子を除く・殺す直前に照合し直す）を止める。 */
    reapOrphans: (session, l) => reapProcs(session, { log: l, match: { matchCommand: matchesCodexSession } }),

    defaultHome(env) {
      const dir = env.CODEX_HOME || join(homedir(), ".codex");
      return { id: "default", env: { CODEX_HOME: dir }, dir };
    },

    // 続きの起動の前に canResume で確かめるので、起動の後に「復帰できなかった」とは言わない
    resumeFailed: () => false,

    async resolveExecutable(config) {
      const r = await resolve(config.path, log);
      if (!r.ok) return null;
      exePath = r.path;
      return { path: r.path, source: r.source };
    },

    async buildLaunch(input: LaunchInput, exe, baseEnv) {
      exePath = exe.path;
      const mcp = Object.fromEntries(Object.entries(input.mcp).filter(([name]) => !CODEX_EXCLUDED_MCP.includes(name)));
      return buildCodexLaunch({ ...input, mcp }, exe, { ...baseEnv, ...input.configEnv });
    },

    createSignals(host: AgentHost, opts?: { prompt?: string }): AgentSignals {
      const s = createCodexSignals({ host, ...(deps.now ? { now: deps.now } : {}), ...(deps.intervalMs !== undefined ? { intervalMs: deps.intervalMs } : {}), ...(opts?.prompt ? { prompt: deliveredPrompt(opts.prompt) } : {}) });
      return { screen: s.screen, source: s.source, refresh: s.poll, messages: s.messages };
    },

    sendText: codexSendText,

    async enqueueNotice(input): Promise<NoticeResult> {
      const messages = input.session.signals?.messages;
      const notice = createCodexEnqueueNotice({
        runQueue,
        confirm: (i) => (messages ? messages.confirm(i.conversationId, i.text, i.since ?? 0, i.timeoutMs) : Promise.resolve(false)),
        ...(messages ? { begin: (i: { conversationId: string; text: string }) => messages.begin(i.conversationId, i.text) } : {}),
        log,
        timeoutMs: deps.noticeTimeoutMs ?? NOTICE_DELIVERY_TIMEOUT_MS,
      });
      const refresh = input.session.signals?.refresh.bind(input.session.signals) ?? input.session.refresh;
      return notice({ ...input, session: { ...input.session, ...(refresh ? { refresh } : {}) } });
    },

    canPassPrompt: (prompt, platform) => canPassPromptAsArg(guardPrompt(prompt), platform),

    canResume: (input) => codexCanResume({ cwd: input.cwd, sessionsDir: join(input.home.dir, "sessions"), ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}) }),
  };
}
