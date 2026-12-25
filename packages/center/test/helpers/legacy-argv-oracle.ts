/**
 * Test-only argv oracle, copied unchanged from commit 0fb720ba.
 * packages/agent-bridge/src/plugins/codex/launch.ts
 * packages/center/src/agents/jai/launch.ts
 * packages/agent-bridge/src/plugins/claude/stream-args.ts
 * Never imported by production code.
 */
import type { LaunchInput } from "../../src/agents/types.js";
import type { JaiStartParams } from "../../src/agents/jai/supervisor.js";
import type { ClaudeStreamLaunchOpts } from "../../src/agents/claude/launch.js";

const TUI_ONLY_CONFIG = [/^tui\./, /^check_for_update_on_startup$/];

export function codexAppServerFromArgs(args: readonly string[]): { extraArgs: string[]; model?: string } {
  const extraArgs: string[] = [];
  let model: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === "-m" && i + 1 < args.length) {
      model = args[++i];
      continue;
    }
    if (a === "-c" && i + 1 < args.length) {
      const kv = args[++i]!;
      const key = kv.slice(0, Math.max(0, kv.indexOf("=")));
      if (!key || TUI_ONLY_CONFIG.some((r) => r.test(key))) continue;
      extraArgs.push("-c", kv);
    }
  }
  return { extraArgs, ...(model ? { model } : {}) };
}

export const JAI_START_FLAG = "--bantou-start";

export const JAI_EXCLUDED_MCP: readonly string[] = ["bantou-messenger"];

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function jaiLaunchArgs(start: JaiStartParams): string[] {
  return [JAI_START_FLAG, JSON.stringify(start)];
}

export function jaiStartFromArgs(args: readonly string[] | undefined): JaiStartParams {
  const i = args ? args.indexOf(JAI_START_FLAG) : -1;
  const raw = i >= 0 ? args?.[i + 1] : undefined;
  if (raw === undefined) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRec(v)) return {};
  const str = (k: string): string | undefined => {
    const x = v[k];
    return typeof x === "string" && x !== "" ? x : undefined;
  };
  const agent = str("agent");
  const model = str("model");
  const project = str("project");
  const instructions = str("instructions");
  const mcp = isRec(v.mcp) && Object.keys(v.mcp).length > 0 ? v.mcp : undefined;
  return { ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(project ? { project } : {}), ...(instructions ? { instructions } : {}), ...(mcp ? { mcp } : {}) };
}

export function jaiStartOf(input: LaunchInput): JaiStartParams {
  const instructions = [input.systemInstructions, input.userInstructions].filter((s): s is string => typeof s === "string" && s.trim() !== "").join("\n\n");
  const mcp = Object.fromEntries(Object.entries(input.mcp).filter(([name]) => !JAI_EXCLUDED_MCP.includes(name)));
  return {
    ...(input.model ? { model: input.model } : {}),
    ...(instructions ? { instructions } : {}),
    ...(Object.keys(mcp).length > 0 ? { mcp } : {}),
  };
}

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
