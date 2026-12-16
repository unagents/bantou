/**
 * 一時チャット（sub）の can_use_tool の判定。Bash は judgeBash、変える道具は deny、読む道具は allow、
 * bantou の MCP は役割 sub の許可リスト、ほかは画面で聞く（ask）。
 * ※ D2 が PreToolUse の hook 用に同種の関数を作っている。後で 1 つにまとめる。
 */
import { judgeBash } from "./bash-policy.js";
import { SUB_ALLOWED_COORDINATOR_TOOLS, SUB_ALLOWED_TOOLS } from "./temp-tools.js";
import type { PolicyResult } from "./types.js";

const DENY_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const ALLOW_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "Task"]);

export function judgeTempTool(toolName: string, input: unknown): PolicyResult {
  if (toolName === "Bash") {
    const cmd = input && typeof input === "object" && typeof (input as { command?: unknown }).command === "string" ? (input as { command: string }).command : "";
    return judgeBash(cmd);
  }
  if (DENY_TOOLS.has(toolName)) return { decision: "deny", reason: `一時チャットでは「${toolName}」は使えない（変える作業は main の cap に任せる）`, commands: [] };
  if (ALLOW_TOOLS.has(toolName)) return { decision: "allow", reason: "読むだけの道具", commands: [] };
  const m = /^mcp__([^_].*?)__(.+)$/.exec(toolName);
  if (m && m[1] === "bantou") {
    if (SUB_ALLOWED_TOOLS.includes(m[2]) || SUB_ALLOWED_COORDINATOR_TOOLS.includes(m[2])) return { decision: "allow", reason: "役割 sub の許可リスト", commands: [] };
    return { decision: "deny", reason: `一時チャットでは「${m[2]}」は使えない（読むだけの道具と main への送信だけ許している）`, commands: [] };
  }
  return { decision: "ask", reason: "表に無い道具。画面で聞く", commands: [] };
}
