/**
 * 一時チャットの第一の関門（PreToolUse hook の center 側）。全部の道具の呼び出しを 1 つの表で判定する。
 * - judgeTool: 道具名 + 入力 → allow / deny / ask + 理由（純関数・例外を投げない・表に無い物は ask）。
 * - handleGate: http の口の handler（関数だけ。結線は別）。認証は一時チャットの token（役割 sub）。
 * hook 側（gate-hook.ts）は、このどの失敗でも exit 2 で道具を止める。
 */
import { selfCommand } from "../status-line.js";
import { judgeBash } from "./bash-policy.js";
import { judgePathTool, judgeWebFetch } from "./path-policy.js";
import { SUB_ALLOWED_COORDINATOR_TOOLS, SUB_ALLOWED_TOOLS } from "./temp-tools.js";
import { isTempKey } from "./types.js";

export type GateDecision = "allow" | "deny" | "ask";
export interface GateResult {
  decision: GateDecision;
  reason: string;
}
export interface GateOptions {
  /** 利用者の MCP の道具が readOnlyHint === true か。分からなければ undefined（→ ask）。 */
  mcpReadOnly?(server: string, tool: string): boolean | undefined;
  /** center の state dir（読めない場所）と相対 path の基準 */
  stateDir?: string;
  cwd?: string;
}

// ToolSearch は MCP の道具の定義を読むだけ（呼ぶ時は別に関門を通る）。Skill も中で呼ぶ道具が関門を通る。
// TodoWrite・Task* は自分の作業の表（画面だけ）。MCP の resource は読むだけ。
const ALLOW_TOOLS = new Set([
  "WebSearch", "Task", "Agent", "ToolSearch", "Skill", "TodoWrite",
  "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ListMcpResourcesTool", "ReadMcpResourceTool",
]);
const DENY_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const PATH_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);
const BANTOU_MCP = "bantou";
const COORDINATOR_MCP = "bantou-coordinator";

const res = (decision: GateDecision, reason: string): GateResult => ({ decision, reason });

/** `mcp__<server>__<tool>` を分ける。server に `__` は含まれない前提（最初の `__` で切る）。 */
export function splitMcpName(name: string): { server: string; tool: string } | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  const rest = name.slice(5);
  const i = rest.indexOf("__");
  if (i <= 0 || i + 2 >= rest.length) return undefined;
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) };
}

export function judgeTool(name: unknown, input: unknown, opts: GateOptions = {}): GateResult {
  try {
    if (typeof name !== "string" || name === "") return res("deny", "道具の名前が無い");
    if (DENY_TOOLS.has(name)) return res("deny", `一時チャットでは「${name}」は使えない（変える作業は main に頼む）`);
    if (name === "Bash") {
      const cmd = typeof input === "object" && input !== null ? (input as { command?: unknown }).command : undefined;
      if (typeof cmd !== "string") return res("deny", "Bash の command が文字列でない");
      const inp = input as Record<string, unknown>;
      if (inp.dangerouslyDisableSandbox !== undefined && inp.dangerouslyDisableSandbox !== false) return res("deny", "一時チャットでは sandbox を外せない");
      if (inp.run_in_background !== undefined && inp.run_in_background !== false) return res("deny", "一時チャットでは裏で流さない");
      const r = judgeBash(cmd, { ...(opts.stateDir ? { stateDir: opts.stateDir } : {}), ...(opts.cwd ? { cwd: opts.cwd } : {}) });
      const known = new Set(["command", "description", "timeout", "run_in_background", "dangerouslyDisableSandbox"]);
      if (r.decision === "allow" && Object.keys(inp).some((k) => !known.has(k))) return res("ask", "知らない引数が付いた Bash");
      return res(r.decision, r.reason);
    }
    if (PATH_TOOLS.has(name)) {
      const r = judgePathTool(name, input, { ...(opts.stateDir ? { stateDir: opts.stateDir } : {}), ...(opts.cwd ? { cwd: opts.cwd } : {}) });
      return res(r.decision, r.reason);
    }
    if (name === "WebFetch") {
      const r = judgeWebFetch(input);
      return res(r.decision, r.reason);
    }
    if (ALLOW_TOOLS.has(name)) return res("allow", "読む・調べる道具");
    const m = splitMcpName(name);
    if (m) {
      if (m.server === BANTOU_MCP) return SUB_ALLOWED_TOOLS.includes(m.tool) ? res("allow", "bantou の読む道具") : res("deny", `一時チャットでは bantou の「${m.tool}」は使えない`);
      if (m.server === COORDINATOR_MCP) return SUB_ALLOWED_COORDINATOR_TOOLS.includes(m.tool) ? res("allow", "統括の読む道具") : res("deny", `一時チャットでは統括の「${m.tool}」は使えない（session_brief だけ使える）`);
      if (/^bantou/i.test(m.server) || /messenger/i.test(m.server)) return res("deny", `一時チャットでは「${m.server}」の道具は使えない`);
      if (m.server === "memory" && m.tool === "event") return res("deny", "一時チャットでは外部記憶へ書けない");
      return opts.mcpReadOnly?.(m.server, m.tool) === true ? res("allow", "readOnlyHint の道具") : res("ask", "読むだけと分からない MCP の道具");
    }
    return res("ask", `表に無い道具「${name.slice(0, 80)}」`);
  } catch {
    return res("deny", "判定の失敗（断る）");
  }
}

export interface GateDeps extends GateOptions {
  /** window の header（X-Bantou-Session）と token から役割を決める（SessionTokens.authenticate）。 */
  authenticate(name: string, token: string): { role: "main" | "sub"; main: string } | undefined;
}
export interface GateRequest {
  /** X-Bantou-Session の値（一時チャットの鍵） */
  session: string | undefined;
  /** Authorization の値 */
  authorization: string | undefined;
  /** body の文字列 */
  body: string;
}
export type GateResponse = { status: 200; json: GateResult } | { status: 400 | 401; json: { error: string } };

/** http の口の handler（POST の body = {tool_name, tool_input}）。token・body の中身は答えにも log にも出さない。 */
export function handleGate(deps: GateDeps, req: GateRequest): GateResponse {
  const m = /^Bearer (.+)$/.exec(req.authorization ?? "");
  const key = req.session;
  if (!m || !key || !isTempKey(key)) return { status: 401, json: { error: "unauthorized" } };
  let who: { role: "main" | "sub"; main: string } | undefined;
  try {
    who = deps.authenticate(key, m[1]);
  } catch {
    who = undefined;
  }
  if (!who || who.role !== "sub") return { status: 401, json: { error: "unauthorized" } };
  let b: unknown;
  try {
    b = JSON.parse(req.body);
  } catch {
    return { status: 400, json: { error: "bad body" } };
  }
  if (typeof b !== "object" || b === null || typeof (b as { tool_name?: unknown }).tool_name !== "string") return { status: 400, json: { error: "bad body" } };
  const r = b as { tool_name: string; tool_input?: unknown; cwd?: unknown };
  return { status: 200, json: judgeTool(r.tool_name, r.tool_input, typeof r.cwd === "string" && r.cwd.startsWith("/") ? { ...deps, cwd: r.cwd } : deps) };
}

export interface GateHookConfig {
  /** center の関門の URL（例 http://127.0.0.1:PORT/temp-gate） */
  url: string;
  /** hook として起こす argv。省略時は center 自身の副 command（selfCommand + temp-gate-hook）。 */
  command?: string[];
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** center 自身を `temp-gate-hook` で起こす argv（compiled は実行ファイル 1 本、bun / node は script つき）。 */
export const gateHookArgv = (): string[] => [...selfCommand(), "temp-gate-hook"];

/** settings の hooks.PreToolUse に足す 1 件。全部の道具（matcher "*"）。 */
export function gateHookEntry(c: GateHookConfig): { matcher: string; hooks: { type: "command"; command: string; timeout: number }[] } {
  return { matcher: "*", hooks: [{ type: "command", command: (c.command ?? gateHookArgv()).map(shq).join(" "), timeout: 20 }] };
}
