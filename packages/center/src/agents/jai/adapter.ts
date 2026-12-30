/**
 * JAI の部品（InteractiveAgentAdapter。docs/jai-integration-design.md 3 章）。
 * JAI は端末の道を持たない（会話の道だけ。橋と 1 行 1 JSON で話す）。端末向けの口（sendText・createSignals・enqueueNotice）は持たないか、最小の実装。
 * 能力の値: conversationId は橋の作りで決まる（agent-assigned）。instructions は every-launch（#94: 続きの起動でも SDK の systemPrompt に渡り、最初の request から届く）。
 */
import { log as defaultLog } from "../../log.js";
import type { AgentCapabilityTable, InteractiveAgentAdapter } from "../types.js";
import { buildJaiLaunch } from "./launch.js";
import { jaiDefaultDir } from "./named.js";
import { resolveJai } from "./sdk.js";

export const JAI_CAPABILITIES: AgentCapabilityTable = {
  label: "JAI",
  remoteUrl: false,
  backgroundCount: false,
  outputStyle: false,
  // #94: 起動のたびに SDK の systemPrompt へ渡す。同じ会話の続き（resume）でも、その時の設定が最初の request から届く（固定の SDK で確かめた）
  instructions: "every-launch",
  conversationId: "agent-assigned",
  messenger: "stand-in",
  centerModel: false,
  conversation: true,
  tempChat: false,
  launchContext: "center",
  history: "self",
};

export interface JaiAdapterDeps {
  resolve?: typeof resolveJai;
  log?: (msg: string) => void;
}

export function createJaiAdapter(deps: JaiAdapterDeps = {}): InteractiveAgentAdapter {
  const log = deps.log ?? defaultLog;
  const resolve = deps.resolve ?? resolveJai;
  return {
    id: "jai",
    capabilities: JAI_CAPABILITIES,

    /** 置き場は橋が HOME・XDG_CONFIG_HOME から決める（named.ts）。置き場だけを渡す専用の env は無いので、env には何も足さない。 */
    defaultHome(env) {
      return { id: "default", env: {}, dir: jaiDefaultDir(env) };
    },

    async resolveExecutable(config) {
      const r = await resolve(config.path, log);
      return r.ok ? { path: r.path, source: r.source } : null;
    },

    async buildLaunch(input, exe, baseEnv) {
      return buildJaiLaunch(input, exe, baseEnv);
    },

    // 端末が無い。発言は会話の supervisor の send で送る
    sendText: () => ({ send: false, reason: "state-unknown" }),

    // 起動の指示は最初の発言として stdin で送る（引数の上限に掛からない）
    canPassPrompt: () => true,

    // 橋に「その dir の直近」を続ける口は無い。会話の id が在る時だけ続きにできる（在るかは橋が start で答える）
    canResume: async (input) => input.conversationId !== undefined && input.conversationId !== "",

    resumeFailed: () => false,
  };
}
