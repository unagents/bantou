/**
 * claude の部品を 1 つにまとめる（InteractiveAgentAdapter）。remote-control.ts・wrapper.ts・startup-prompt.ts にあった claude の知識
 * （引数、画面の読み取り、指示が書かれたかの照合、`--continue` の失敗の判定、従来の `claude remote-control` の形）をここから出す。
 * 作業状態は hook（center の HTTP が受けて hub へ渡す）から読むので、ここの signals は画面と指示の照合だけ。
 */
import { canPassPromptAsArg } from "../../startup-prompt.js";
import type { Logger } from "../../log.js";
import type { SessionMcp } from "../../mcp-session.js";
import { mergeChildEnv } from "./parent-env.js";
import { buildClaudeWrapperLaunch, buildRcArgs, redactSessionArgs } from "./launch.js";
import { reapOrphans } from "./reap.js";
import { claudeConfigDir } from "./context-usage.js";
import { resolveClaude } from "./path.js";
import { createClaudeProjectScreen, createClaudeScreen } from "./screen.js";
import { PROMPT_POLL_MS, PROMPT_POLL_SLOW_MS, promptWritten, snapshotTranscripts, transcriptDir, watchPromptSent, type PromptWatch } from "./transcript.js";
import type { ReferencePlugins } from "./reference-plugins.js";
import type { AgentCapabilities, AgentHost, AgentSignals, InteractiveAgentAdapter, LaunchInput, LaunchPlan, SignalSource } from "../types.js";

export const CLAUDE_CAPABILITIES: AgentCapabilities = {
  label: "Claude",
  remoteUrl: true,
  backgroundCount: true,
  outputStyle: true,
  instructions: "every-launch",
  conversationId: "caller-assigned",
  messenger: "in-session",
};

/** `--continue` の起動がこの時間内に接続前で終了したら「復帰できなかった」とみなす。 */
export const CONTINUE_FAILURE_WINDOW_MS = 30_000;

export interface ClaudeAdapterDeps {
  log: Logger;
  /** session 向け MCP 窓口の URL。http で待ち受けていない（stdio）時は null。 */
  mcpUrl: () => string | null;
  /** statusLine のサブコマンドが center 自身を再実行する argv。 */
  statusLineSelf?: string[];
  mcpOf?: (name: string, mcpUrl: string | null) => SessionMcp;
  serversOf?: (name: string) => string[] | undefined;
  systemInstructions?: {
    build: (ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string;
    labels: string[] | ((ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string[]);
  };
  referencePlugins?: ReferencePlugins;
}

/** 指示が記録に書かれた事を知る読み手。 */
function createPromptSource(prompt: string, before: Map<string, number>, dir: string): { source: SignalSource; delivered: () => boolean } {
  let watch: PromptWatch | null = null;
  return {
    source: {
      start(ctx) {
        watch = watchPromptSent({
          dir,
          prompt,
          before,
          intervalMs: () => (ctx.slow?.() ? PROMPT_POLL_SLOW_MS : PROMPT_POLL_MS),
          ...(ctx.promptGiveUp ? { stopWhen: ctx.promptGiveUp } : {}),
          onSeen: () => ctx.onEvents([{ type: "prompt-delivered", at: Date.now() }]),
        });
      },
      ingest() {},
      stop() {
        watch?.stop();
        watch = null;
      },
    },
    delivered: () => promptWritten(dir, prompt, before),
  };
}

export function createClaudeAdapter(deps: ClaudeAdapterDeps): InteractiveAgentAdapter {
  return {
    id: "claude",
    capabilities: CLAUDE_CAPABILITIES,

    defaultHome: (env) => ({ id: "default", env: {}, dir: claudeConfigDir(env) }),

    async resolveExecutable(config) {
      const r = await resolveClaude(config.path, deps.log);
      return { path: r.path, source: r.source };
    },

    async buildLaunch(input: LaunchInput, exe, baseEnv): Promise<LaunchPlan> {
      const env = mergeChildEnv(baseEnv, input.configEnv);
      const built = buildClaudeWrapperLaunch({
        name: input.session,
        projectPath: input.cwd,
        permissionMode: input.permissionMode ?? "auto",
        claudePath: exe.path,
        resume: input.mode.kind === "resume",
        prompt: input.startupPrompt ?? "",
        ...(input.model ? { model: input.model } : {}),
        instructions: input.userInstructions ?? "",
        addDirs: input.addDirs ?? [],
        ...(deps.referencePlugins ? { referencePlugins: deps.referencePlugins } : {}),
        outputStyle: input.outputStyle ?? "",
        memory: input.memory ?? null,
        env,
        secretEnv: input.secretEnv,
        mcpUrl: deps.mcpUrl,
        ...(deps.statusLineSelf ? { statusLineSelf: deps.statusLineSelf } : {}),
        ...(deps.mcpOf ? { mcpOf: deps.mcpOf } : {}),
        ...(deps.serversOf ? { serversOf: deps.serversOf } : {}),
        ...(deps.systemInstructions ? { buildSystem: deps.systemInstructions.build } : {}),
        log: input.host.log,
      });
      const labels = deps.systemInstructions
        ? typeof deps.systemInstructions.labels === "function"
          ? deps.systemInstructions.labels({ session: input.session, memory: built.memory !== null, coordinator: built.coordinator, resession: built.resession, ...(deps.serversOf?.(input.session) !== undefined ? { servers: deps.serversOf(input.session)! } : {}) } as Parameters<typeof deps.systemInstructions.labels>[0])
          : [...deps.systemInstructions.labels]
        : undefined;
      return {
        command: exe.path,
        args: built.args,
        env: built.env,
        // 伏せるのは「最初の `--` の後が claude」の形で数える（pty wrapper の区切りの `--` を仮に前に置く）
        display: [exe.path, ...redactSessionArgs(["--", exe.path, ...built.args]).slice(2)],
        ...(input.stop ? { stop: input.stop } : {}),
        pty: true,
        hasInstructions: !!input.userInstructions,
        ...(labels ? { instructionLabels: labels } : {}),
      };
    },

    buildProjectLaunch(input, exe, baseEnv): LaunchPlan {
      const args = buildRcArgs({ name: input.name, spawn: input.spawn as never, ...(input.capacity !== undefined ? { capacity: input.capacity } : {}), permissionMode: input.permissionMode as never }, undefined, { continue: input.resume });
      return { command: exe.path, args, env: mergeChildEnv(baseEnv, input.configEnv), display: args, pty: false };
    },

    reapOrphans: (session, log) => reapOrphans(session, { log }),

    createProjectScreen: (opts) => createClaudeProjectScreen(opts),

    createSignals(_host: AgentHost, opts): AgentSignals {
      const screen = createClaudeScreen({ autoConsent: opts?.autoConsent === true });
      if (!opts?.prompt) {
        return { screen, source: { start() {}, ingest() {}, stop() {} }, refresh: async () => {} };
      }
      const dir = transcriptDir(opts.cwd ?? process.cwd(), opts.env ?? process.env);
      const p = createPromptSource(opts.prompt, snapshotTranscripts(dir), dir);
      const source: SignalSource = p.source;
      return { screen, source, refresh: async () => {}, promptDeliveredNow: p.delivered };
    },

    // 本文は bracketed paste で 1 回の貼り付けとして入れ、Enter は 400ms 置いて別に送る（resession.ts の pasteInput・approval-notify.ts と同じ間隔と列。まだ本体はこの口を通っていない）
    sendText: (text) => ({ send: true, plan: { steps: [{ bytes: Buffer.from(`\u001b[200~${text}\u001b[201~`), delayAfterMs: 400 }, { bytes: Buffer.from("\r"), delayAfterMs: 0 }] } }),

    canPassPrompt: (prompt, platform) => canPassPromptAsArg(prompt, platform),

    // claude は事前に分からない（約 4 時間以内の記録が無いと --continue で error exit する）。失敗は resumeFailed で見る
    canResume: async () => true,

    resumeFailed: (info) => !info.ready && !info.screenBlocked && info.elapsedMs < CONTINUE_FAILURE_WINDOW_MS,
  };
}

