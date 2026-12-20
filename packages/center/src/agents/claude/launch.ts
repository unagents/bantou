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
import { buildWrapperPrefix, MEMORY_TOKEN_ENV } from "../../wrapper.js";
import { bantouAllowRules, mcpConfigJson } from "./mcp.js";
import { capSessionName } from "../../session-name.js";
import type { ProjectConfig } from "../../config.js";
import type { StopStrategy } from "../types.js";
import type { ReferencePlugins } from "./reference-plugins.js";

export interface ClaudeWrapperLaunchInput {
  name: string;
  projectPath: string;
  permissionMode: string;
  claudePath: string;
  resume: boolean;
  prompt: string;
  model?: string;
  instructions: string;
  /** 参照フォルダ（--settings の permissions.additionalDirectories。信頼の確認が出ない）。 */
  addDirs: string[];
  /** 参照フォルダの skill・command・agent を plugin（--plugin-dir）で渡す置き場。無ければ plugin は作らない。 */
  referencePlugins?: Pick<ReferencePlugins, "sync">;
  outputStyle: string;
  memory: MemorySettingDef | null;
  /** 子の env（center の env と設定 file の env を合わせ、claude の除外を済ませた物）。 */
  env: NodeJS.ProcessEnv;
  /** この起動の secret の env（session の token など。argv・log に出さない）。 */
  secretEnv: Record<string, string>;
  mcpUrl: () => string | null;
  statusLineSelf?: string[];
  mcpOf?: (name: string, mcpUrl: string | null) => SessionMcp;
  serversOf?: (name: string) => string[] | undefined;
  buildSystem?: (ctx: { session: string; memory?: boolean; coordinator?: boolean; resession?: boolean }) => string;
  log: (msg: string) => void;
}

export interface ClaudeWrapperLaunch {
  /** claude 自身の引数（pty wrapper の引数は含まない）。 */
  args: string[];
  env: NodeJS.ProcessEnv;
  memory: MemorySettingDef | null;
  coordinator: boolean;
  resession: boolean;
}

export function buildClaudeWrapperLaunch(i: ClaudeWrapperLaunchInput): ClaudeWrapperLaunch {
  const { name, log } = i;
  let memory = i.memory;
  const mcpUrl = i.mcpUrl();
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
    ...(mcpUrl ? statusLineSettings(statusLineCommand(statusLineUrl(mcpUrl, name), i.statusLineSelf), hookCommand(hookUrl(mcpUrl, name), i.statusLineSelf)) : {}),
    ...(outputStyle ? { outputStyle: OUTPUT_STYLE_NAME } : {}),
    // bantou 自身の MCP tool を許可（allow は利用者の allow と連結され、利用者の deny が優先される）
    permissions: {
      allow: bantouAllowRules({ bantou: !!mcpUrl, memory: memory !== null, ...(mcp ? { extra: mcp.allow } : {}) }),
      ...(mcp?.deny.length ? { deny: mcp.deny } : {}),
      ...(additionalDirectories.length ? { additionalDirectories } : {}),
    },
  };
  const args = buildClaudeArgs({
    name,
    permissionMode: i.permissionMode,
    mcpConfig: mcpConfigJson(mcpUrl, name, mem?.entry, mcp?.servers),
    settings: Object.keys(settings).length ? JSON.stringify(settings) : null,
    resume: i.resume,
    ...(i.prompt ? { prompt: i.prompt } : {}),
    ...(i.model ? { model: i.model } : {}),
    ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
    ...(refs.pluginDirs.length ? { pluginDirs: refs.pluginDirs } : {}),
  });
  const env: NodeJS.ProcessEnv = { ...i.env, ...i.secretEnv };
  // 外部記憶の値は env だけで渡す（argv・--mcp-config・log・status には出さない）。継承分の同名の変数は消してから入れる
  delete env[MEMORY_TOKEN_ENV];
  for (const k of Object.keys(env)) if (k.startsWith(MEMORY_SECRET_ENV_PREFIX)) delete env[k];
  if (mem) Object.assign(env, mem.env);
  // 保存した接続の鍵も env だけ。継承分の同名の変数は消してから入れる
  for (const k of Object.keys(env)) if (k.startsWith(MCP_SECRET_ENV_PREFIX)) delete env[k];
  if (mcp) Object.assign(env, mcp.env);
  return { args, env, memory, coordinator, resession };
}

/** claude の引数（`--remote-control <名前>` の対話の形）。pty wrapper の引数は含まない。 */
export function buildClaudeArgs(opts: {
  /** session 名（内部の識別子）。claude へは capSessionName(name) を渡す。 */
  name: string;
  permissionMode: string;
  mcpConfig: string | null;
  /** claude の --settings にそのまま渡す JSON 文字列（statusLine・hooks・outputStyle・permissions）。無ければ付けない。 */
  settings?: string | null;
  resume: boolean;
  /** claude の --model にそのまま渡す。無ければ付けない。 */
  model?: string;
  /** claude の --append-system-prompt にそのまま渡す（argv の 1 引数。shell は通らない）。空・未指定なら付けない。 */
  appendSystemPrompt?: string;
  /** claude の --plugin-dir に 1 つずつ渡す dir（参照フォルダの skill など。agents/claude/reference-plugins.ts）。空・未指定なら付けない。 */
  pluginDirs?: string[];
  /** この起動で渡す指示。claude の引数の最後に `-- <指示文>` で足す（入力欄を通らない）。空・未指定なら付けない。 */
  prompt?: string;
}): string[] {
  return [
    "--remote-control",
    capSessionName(opts.name),
    "--permission-mode",
    opts.permissionMode,
    ...(opts.model ? ["--model", opts.model] : []),
    ...(opts.appendSystemPrompt ? ["--append-system-prompt", opts.appendSystemPrompt] : []),
    ...(opts.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d]),
    ...(opts.mcpConfig ? ["--mcp-config", opts.mcpConfig] : []),
    ...(opts.settings ? ["--settings", opts.settings] : []),
    ...(opts.resume ? ["--continue"] : []),
    // wrapper（Rust の parse_args）は最初の `--` 以降をそのまま program に渡すので、claude 側の `--` はここで衝突しない
    ...(opts.prompt ? ["--", opts.prompt] : []),
  ];
}

/** pty wrapper の引数全体（wrapper 自身のオプション + `--` + claude とその引数）。 */
export function buildWrapperArgs(opts: Parameters<typeof buildClaudeArgs>[0] & { claudePath: string; cols?: number; rows?: number; stop?: StopStrategy }): string[] {
  return [...buildWrapperPrefix(opts), "--", opts.claudePath, ...buildClaudeArgs(opts)];
}

/** `--mcp-config` の値（JSON）を接続の名前だけにした表示。読めない時も値は出さない。 */
function redactMcpConfig(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    const servers = typeof parsed === "object" && parsed !== null ? (parsed as { mcpServers?: unknown }).mcpServers : undefined;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return "<mcp: ?>";
    return `<mcp: ${Object.keys(servers).join(", ")}>`;
  } catch {
    return "<mcp: ?>";
  }
}

/** status / log 用の引数列。`--append-system-prompt` と起動の指示（2 つ目の `--` の次）は「<N 文字>」、`--mcp-config` は接続の名前だけに置き換える。 */
export function redactSessionArgs(args: string[]): string[] {
  const out = [...args];
  const dashes = out.flatMap((a, i) => (a === "--" ? [i] : []));
  if (dashes.length >= 2 && dashes[1] + 1 < out.length) out[dashes[1] + 1] = `<${out[dashes[1] + 1].length} 文字>`;
  for (let i = 0; i + 1 < out.length; i++) {
    if (out[i] === "--append-system-prompt") out[i + 1] = `<${out[i + 1].length} 文字>`;
    else if (out[i] === "--mcp-config") out[i + 1] = redactMcpConfig(out[i + 1]);
  }
  return out;
}

/**
 * 従来の `claude remote-control` の引数を組み立てる。
 * claude 2.1.312 は --continue を --spawn / --capacity と併用するとエラー終了する
 * ("--session-id and --continue cannot be used with --spawn, --capacity, or --create-session-in-dir.")。
 * そのため spawn が未指定 / same-dir かつ capacity 未指定の時は --spawn / --capacity を付けず、--continue を許す。
 * spawn が worktree / session、または capacity 指定がある時は --spawn / --capacity を付け、--continue は付けない。
 */
export function buildRcArgs(project: Pick<ProjectConfig, "name" | "spawn" | "capacity" | "permissionMode">, _cfg: unknown, opts: { continue: boolean }): string[] {
  const plain = (project.spawn === undefined || project.spawn === "same-dir") && !project.capacity;
  return [
    "remote-control",
    "--name",
    capSessionName(project.name),
    ...(plain ? [] : ["--spawn", project.spawn ?? "same-dir"]),
    "--permission-mode",
    project.permissionMode,
    ...(project.capacity ? ["--capacity", String(project.capacity)] : []),
    ...(plain && opts.continue ? ["--continue"] : []),
  ];
}

/**
 * claude の引数（stream の形。会話の表示 = conversation/claude-stream-driver.ts が使う）。
 * `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`
 * に、任意の `--resume <id>`・`--model`・`--append-system-prompt`・`--plugin-dir`・`--mcp-config`・`--settings` を足す。
 * TUI の形（buildClaudeArgs）は変えない。指示は引数でなく stdin の JSON 行で渡す。
 */
export function buildClaudeStreamArgs(opts: {
  /** 続きにする claude の session id。無ければ新しい会話。 */
  resume?: string;
  permissionMode?: string;
  model?: string;
  appendSystemPrompt?: string;
  pluginDirs?: string[];
  mcpConfig?: string | null;
  settings?: string | null;
}): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
    ...(opts.permissionMode ? ["--permission-mode", opts.permissionMode] : []),
    ...(opts.resume ? ["--resume", opts.resume] : []),
    ...(opts.model ? ["--model", opts.model] : []),
    ...(opts.appendSystemPrompt ? ["--append-system-prompt", opts.appendSystemPrompt] : []),
    ...(opts.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d]),
    ...(opts.mcpConfig ? ["--mcp-config", opts.mcpConfig] : []),
    ...(opts.settings ? ["--settings", opts.settings] : []),
  ];
}

/** stream の起動に渡す物（buildClaudeStreamArgs の引数のうち resume 以外）。 */
export type ClaudeStreamLaunchOpts = Omit<Parameters<typeof buildClaudeStreamArgs>[0], "resume">;

/**
 * 今の TUI の引数（buildClaudeArgs の形）から、stream の起動に同じ中身で渡す物を抜く（会話の表示 B11b）。
 * --permission-mode・--model・--append-system-prompt・--plugin-dir・--mcp-config・--settings を同じ値で渡す。
 * TUI だけに要る物（--remote-control・--continue・起動の指示 `-- <文>`・--settings の statusLine）は渡さない。
 */
export function claudeStreamOptsFromArgs(args: readonly string[]): ClaudeStreamLaunchOpts {
  const out: ClaudeStreamLaunchOpts = {};
  const pluginDirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    const v = args[i + 1];
    if (v === undefined) break;
    if (a === "--permission-mode") out.permissionMode = v;
    else if (a === "--model") out.model = v;
    else if (a === "--append-system-prompt") out.appendSystemPrompt = v;
    else if (a === "--plugin-dir") pluginDirs.push(v);
    else if (a === "--mcp-config") out.mcpConfig = v;
    else if (a === "--settings") {
      const s = JSON.parse(v) as Record<string, unknown>;
      delete s.statusLine;
      if (Object.keys(s).length) out.settings = JSON.stringify(s);
    } else continue;
    i++;
  }
  if (pluginDirs.length) out.pluginDirs = pluginDirs;
  return out;
}
