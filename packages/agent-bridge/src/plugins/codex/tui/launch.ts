/**
 * codex の起動の組み立て（codex-cli 0.174.0 の実測に基づく）。
 * 新しい会話: `codex --no-daemon [opts] -- "<指示>"`。再開: `codex resume <id> --no-daemon [opts] -- "<指示>"`（id が無い再開は組み立てない。本体は新しい会話で起こす）。
 * 許可は `-s workspace-write -a on-request`（作業 dir の中は書ける。外は利用者に聞く）。許可と sandbox を外す引数は使わない。
 * 止まる画面: 更新の知らせは設定で出さない。作業 dir は -C。フォルダの信頼の確認は、利用者の代わりに信頼しない（出たら端末に出して利用者が答える）ので設定しない。
 */
import { SHELL_ENV_EXCLUDE_PATTERNS, type CodexMcpResult, type McpServerDef } from "../mcp.js";
import { tomlArray, tomlString, tomlTable } from "../toml.js";
import { join } from "node:path";
import { isTuiOnlyCodexConfig, readCodexWorkspaceWriteNetworkAccess, type CodexLaunchOptions } from "../launch.js";

// center の agents/types.ts の LaunchInput・LaunchPlan・StopStrategy のうち、ここが読む・作る物だけ（構造で合う。plugin から center は import しない）。
export type TuiStopStrategy = { kind: "signal" } | { kind: "close-pty" };
export interface TuiLaunchInput {
  cwd: string;
  mode: { kind: "new" } | { kind: "resume"; conversationId?: string };
  startupPrompt?: string;
  model?: string;
  systemInstructions?: string;
  addDirs?: string[];
  /** 許可の方式（center の permission mode）。TUI の argv には使わず、型付きの option に載せるだけ（Issue #126）。 */
  permissionMode?: string;
  mcp: Record<string, McpServerDef>;
  userInstructions?: string;
  secretEnv: Record<string, string>;
  home: { env: Record<string, string> };
  host: { log(msg: string): void };
}
export interface TuiLaunchPlan {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  display: string[];
  stop?: TuiStopStrategy;
  hasInstructions?: boolean;
  refuse?: string;
  /** app-server（会話の道）へ渡す型付きの起動 option。argv からは読み直さない（Issue #126）。 */
  options?: CodexLaunchOptions;
}
/** center の物に依る 2 つ（MCP の変換と、指示を引数で渡せる長さか）。引数で渡す。 */
export interface CodexTuiLaunchDeps {
  toCodexMcp(mcp: Record<string, McpServerDef>, env: Record<string, string | undefined>): CodexMcpResult;
  canPassPromptAsArg(prompt: string, platform: NodeJS.Platform): boolean;
}

/** 端末の題名に、実行の状態と会話の id を出す（center が会話の id を知る）。 */
export const TERMINAL_TITLE_ITEMS = ["run-state", "thread-id"] as const;

/** system 指示の末尾に足す 1 行（codex は MCP の道具を最初の一覧に出さない事がある）。 */
export const CODEX_TOOL_HINT =
  "bantou の道具は、最初の道具の一覧に出ない事がある。探してから使う。道具の名前は、server 名と道具名の `-` が `_` になる（例: server `bantou-messenger` の `send_message` は `mcp__bantou_messenger` の `send_message`）。";

/**
 * codex を止める時の既定: wrapper に pty を閉じさせて待つ。signal を送ると裏で動いている command が孤児で残る。
 * 終わらなければ wrapper が signal の順へ進む（agents/stop.ts）。
 */
export const CODEX_STOP: TuiStopStrategy = { kind: "close-pty" };

/** codex は `!` で始まる指示を shell の command として実行する。先頭に空白を 1 つ足して、指示として渡す。 */
export const guardPrompt = (p: string): string => (p.startsWith("!") ? ` ${p}` : p);

/** 渡した指示の照合（記録に書かれた文との一致）に使う、実際に渡す形。 */
export const deliveredPrompt = guardPrompt;

function buildCodexArgs(deps: CodexTuiLaunchDeps, input: TuiLaunchInput, baseEnv: NodeJS.ProcessEnv): { args: string[]; display: string[]; mcpEnv: Record<string, string>; skipped: { name: string; reason: string }[]; options: CodexLaunchOptions } {
  const mcpEnvLookup = { ...baseEnv, ...input.home.env, ...input.secretEnv };
  const mcp = deps.toCodexMcp(input.mcp, mcpEnvLookup);

  const opts: string[] = [];
  const shown: string[] = [];
  const push = (a: string, s: string = a): void => {
    opts.push(a);
    shown.push(s);
  };
  push("--no-daemon");
  push("-C"), push(input.cwd);
  if (input.model) push("-m"), push(input.model);
  for (const d of input.addDirs ?? []) push("--add-dir"), push(d);
  push("-s"), push("workspace-write");
  push("-a"), push("on-request");
  // app-server へ渡す設定（TUI だけの key を除く）。argv と同じ値・同じ並びで同時に作る
  const config: string[] = [];
  const conf = (key: string, value: string, shownValue: string = value): void => {
    push("-c");
    opts.push(`${key}=${value}`);
    shown.push(`${key}=${shownValue}`);
    if (!isTuiOnlyCodexConfig(key)) config.push(`${key}=${value}`);
  };
  conf("check_for_update_on_startup", "false");
  conf("tui.terminal_title", tomlArray(TERMINAL_TITLE_ITEMS.map(tomlString)));
  conf("shell_environment_policy.filters", tomlTable(SHELL_ENV_EXCLUDE_PATTERNS.map((p): [string, string] => [p, tomlString("exclude")]), true));
  // 再開でも同じ形で渡す: 会話の作成時に固定され再開では変わらないが、無害
  // 利用者の追加指示（center 共通・session。claude の --append-system-prompt と同じ中身）は system 指示の後ろ。変えた指示は次の新しい会話から効く
  const dev = [input.systemInstructions, input.userInstructions, CODEX_TOOL_HINT].filter((x) => x).join("\n\n");
  conf("developer_instructions", tomlString(dev), `<${dev.length} 文字>`);
  for (const s of mcp.servers) conf(`mcp_servers.${s.name}`, s.value, "<mcp>");

  const head = input.mode.kind === "resume" && input.mode.conversationId ? ["resume", input.mode.conversationId] : [];
  const args = [...head, ...opts];
  const display = [...head, ...shown];
  if (input.startupPrompt) {
    const p = guardPrompt(input.startupPrompt);
    args.push("--", p);
    display.push("--", `<${p.length} 文字>`);
  }
  return { args, display, mcpEnv: mcp.env, skipped: mcp.skipped, options: { kind: "codex", ...(input.model ? { model: input.model } : {}), config, ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}), addDirs: [...(input.addDirs ?? [])] } };
}

/** platform = 指示を引数で渡せる長さの上限を決める OS（既定は今の OS。test が両方を確かめる）。 */
async function buildCodexLaunch(deps: CodexTuiLaunchDeps, input: TuiLaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<TuiLaunchPlan> {
  const refuse = (reason: string): TuiLaunchPlan => ({ command: exe.path, args: [], env: {}, display: [], refuse: reason });
  const bad = Object.keys(input.secretEnv).find((k) => !k.startsWith("BANTOU_"));
  if (bad) return refuse(`鍵の環境変数の名前が BANTOU_ で始まらない（model の shell から隠せない）: ${bad}`);
  if (input.startupPrompt && !deps.canPassPromptAsArg(guardPrompt(input.startupPrompt), platform)) return refuse("起動の指示が長すぎて引数で渡せない");
  const { args, display, mcpEnv, skipped, options } = buildCodexArgs(deps, input, baseEnv);
  for (const s of skipped) input.host.log(`codex に渡さない MCP: ${s.name}（${s.reason}）`);
  const env = { ...baseEnv, ...input.home.env, ...input.secretEnv, ...mcpEnv };
  // Issue #126: 利用者の codex の設定（sandbox_workspace_write.network_access）は、起動する env の CODEX_HOME（無ければ ~/.codex）からここで 1 回だけ読み、型付きの option に載せる
  const networkAccess = readCodexWorkspaceWriteNetworkAccess(env.CODEX_HOME || join(env.HOME || process.env.HOME || "", ".codex"));
  return {
    command: exe.path,
    args,
    env,
    display: [exe.path, ...display],
    stop: CODEX_STOP,
    hasInstructions: !!input.userInstructions,
    options: { ...options, ...(networkAccess === true ? { workspaceWriteNetworkAccess: true } : {}) },
  };
}

/** center の物（deps）を束ねた、起動の組み立て。 */
export function createCodexTuiLaunch(deps: CodexTuiLaunchDeps): {
  buildCodexArgs(input: TuiLaunchInput, baseEnv: NodeJS.ProcessEnv): ReturnType<typeof buildCodexArgs>;
  buildCodexLaunch(input: TuiLaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv, platform?: NodeJS.Platform): Promise<TuiLaunchPlan>;
} {
  return {
    buildCodexArgs: (input, baseEnv) => buildCodexArgs(deps, input, baseEnv),
    buildCodexLaunch: (input, exe, baseEnv, platform) => buildCodexLaunch(deps, input, exe, baseEnv, platform),
  };
}
