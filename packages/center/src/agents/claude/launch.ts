/**
 * claude の起動の組み立て（wrapper 経由）。remote-control.ts の launch から移した（add-agent-adapters task 2.2）。
 * 出力（引数・環境変数）は移す前と同じ（test/golden/claude で固定）。process の監視は remote-control.ts に残る。
 */
import type { MemorySettingDef } from "./launch-types.js";
import { OUTPUT_STYLE_NAME, syncOutputStyleSync } from "./output-style.js";
import { MCP_SECRET_ENV_PREFIX, MEMORY_SECRET_ENV_PREFIX, memoryEntry, type SessionMcp } from "../../mcp-session.js";
import type { McpServerDef } from "../../mcp-server-def.js";
import { hookUrl, statusLineUrl } from "../../status-line.js";
import { hookCommand, statusLineCommand, statusLineSettings } from "./settings.js";
import { buildWrapperArgs, MEMORY_TOKEN_ENV, resolveWrapperPath } from "../../wrapper.js";
import { bantouAllowRules, mcpConfigJson } from "./mcp.js";
import type { Core } from "../../core.js";
import type { SessionTokens } from "../../session-auth.js";
import type { StopStrategy } from "../types.js";
import type { ReferencePlugins } from "../../reference-plugins.js";

export interface ClaudeWrapperLaunchInput {
  name: string;
  projectPath: string;
  permissionMode: Parameters<typeof buildWrapperArgs>[0]["permissionMode"];
  claudePath: string;
  resume: boolean;
  prompt: string;
  model?: string;
  instructions: string;
  /** 参照フォルダ（--settings の permissions.additionalDirectories。信頼の確認が出ない）。 */
  addDirs: string[];
  /** 参照フォルダの skill・command・agent を plugin（--plugin-dir）で渡す置き場。無ければ plugin は作らない。 */
  referencePlugins?: ReferencePlugins;
  outputStyle: string;
  stop?: StopStrategy;
  memory: MemorySettingDef | null;
  env: NodeJS.ProcessEnv;
  wrapper: { core: Core; tokens: SessionTokens; path?: string; mcpUrl: () => string | null; statusLineSelf?: string[] };
  mcpOf?: (name: string, mcpUrl: string | null) => SessionMcp;
  serversOf?: (name: string) => string[] | undefined;
  buildSystem?: (ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string;
  log: (msg: string) => void;
}

export interface ClaudeWrapperLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  memory: MemorySettingDef | null;
  coordinator: boolean;
  resession: boolean;
}

export function buildClaudeWrapperLaunch(i: ClaudeWrapperLaunchInput): ClaudeWrapperLaunch {
  const { name, wrapper: wd, log } = i;
  let memory = i.memory;
  wd.core.register(name);
  const mcpUrl = wd.mcpUrl();
  if (!mcpUrl) log(`session 向け MCP 窓口が無いので bantou の MCP を付けない（messenger のみ）: project=${name}`);
  const servers = i.serversOf?.(name);
  // 保存した MCP の接続。取れなければ付けない（割り当ても無い = 統括の部品も付かない）
  let mcp: SessionMcp | undefined;
  if (i.mcpOf) {
    try {
      mcp = i.mcpOf(name, mcpUrl);
      if (mcp.skipped.length) log(`載せなかった MCP の接続: project=${name} ${mcp.skipped.map((k) => `${k.name}(${k.reason})`).join(", ")}`);
    } catch (err) {
      log(`MCP の接続を取れない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
    }
  }
  const coordinator = mcp?.coordinator === true;
  const resession = !!mcpUrl;
  const sysCtx = { session: name, memory: memory !== null, coordinator, resession, ...(servers !== undefined ? { servers } : {}) };
  const system = i.buildSystem?.(sysCtx) ?? "";
  const appendSystemPrompt = [system, i.instructions].filter((t) => t !== "").join("\n\n");
  // 出力スタイルは project の .claude/output-styles/ に書いて名前で選ぶ。書けなくても起動は止めない（style 無しで起動）
  let outputStyle = false;
  try {
    outputStyle = syncOutputStyleSync(i.projectPath, i.outputStyle);
  } catch (err) {
    log(`出力スタイルを書けない（style 無しで起動）: project=${name} ${(err as Error).message}`);
  }
  // 外部記憶の entry（値は env へ移す）。作れなければ付けない
  let mem: { entry: McpServerDef; env: Record<string, string> } | undefined;
  if (memory) {
    try {
      mem = memoryEntry(memory, name);
    } catch (err) {
      log(`外部記憶の設定を載せられない（付けずに起動）: project=${name} ${err instanceof Error ? err.name : "error"}`);
      memory = null;
    }
  }
  // 参照フォルダは additionalDirectories（信頼の確認が出ない）。中の skill などは、それでは読み込まれないので plugin で渡す
  const refs = i.referencePlugins?.sync(name, i.addDirs) ?? { dir: null, pluginDirs: [] };
  const additionalDirectories = [...i.addDirs, ...(refs.dir ? [refs.dir] : [])];
  const settings = {
    // statusLine は center のものを渡す（利用者の statusLine 設定より優先される）。窓口が無い（stdio）時は付けない
    // hooks（作業状態の通知）も同じ --settings で渡す。利用者の hooks は置き換わらず足し合わされる
    ...(mcpUrl ? statusLineSettings(statusLineCommand(statusLineUrl(mcpUrl, name), wd.statusLineSelf), hookCommand(hookUrl(mcpUrl, name), wd.statusLineSelf)) : {}),
    ...(outputStyle ? { outputStyle: OUTPUT_STYLE_NAME } : {}),
    // bantou 自身の MCP tool を許可（allow は利用者の allow と連結され、利用者の deny が優先される）
    permissions: {
      allow: bantouAllowRules({ bantou: !!mcpUrl, memory: memory !== null, ...(mcp ? { extra: mcp.allow } : {}) }),
      ...(mcp?.deny.length ? { deny: mcp.deny } : {}),
      ...(additionalDirectories.length ? { additionalDirectories } : {}),
    },
  };
  const args = buildWrapperArgs({
    stop: i.stop,
    claudePath: i.claudePath,
    name,
    permissionMode: i.permissionMode,
    mcpConfig: mcpConfigJson(mcpUrl, name, mem?.entry, mcp?.servers),
    settings: Object.keys(settings).length ? JSON.stringify(settings) : null,
    resume: i.resume,
    ...(i.prompt ? { prompt: i.prompt } : {}),
    ...(i.model ? { model: i.model } : {}),
    ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
    ...(refs.pluginDirs.length ? { pluginDirs: refs.pluginDirs } : {}),
    ...(wd.core.size(name) ?? {}),
  });
  const command = wd.path ?? resolveWrapperPath();
  const env: NodeJS.ProcessEnv = { ...i.env, BANTOU_SESSION_TOKEN: wd.tokens.issue(name) };
  // 外部記憶の値は env だけで渡す（argv・--mcp-config・log・status には出さない）。継承分の同名の変数は消してから入れる
  delete env[MEMORY_TOKEN_ENV];
  for (const k of Object.keys(env)) if (k.startsWith(MEMORY_SECRET_ENV_PREFIX)) delete env[k];
  if (mem) Object.assign(env, mem.env);
  // 保存した接続の鍵も env だけ。継承分の同名の変数は消してから入れる
  for (const k of Object.keys(env)) if (k.startsWith(MCP_SECRET_ENV_PREFIX)) delete env[k];
  if (mcp) Object.assign(env, mcp.env);
  return { command, args, env, memory, coordinator, resession };
}
