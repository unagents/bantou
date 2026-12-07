import { dirname, join } from "node:path";
import { wrapperStopArgs } from "./agents/stop.js";
import type { StopStrategy } from "./agents/types.js";

/** wrapper（bantou-pty-wrapper）の場所。env BANTOU_PTY_WRAPPER で上書き、無ければ center の実行ファイルと同じ dir。 */
export function resolveWrapperPath(env: NodeJS.ProcessEnv = process.env, execPath = process.execPath): string {
  if (env.BANTOU_PTY_WRAPPER) return env.BANTOU_PTY_WRAPPER;
  return join(dirname(execPath), process.platform === "win32" ? "bantou-pty-wrapper.exe" : "bantou-pty-wrapper");
}

/** wrapper -> center の 1 行（stdout）。 */
export type WrapperMessage =
  | { t: "started"; pid: number | null }
  | { t: "output"; data: Buffer }
  | { t: "text"; data: string }
  | { t: "exit"; code: number | null; signal: string | null };

/** 1 行を解釈する。壊れた行・未知の t は null。 */
export function parseWrapperLine(line: string): WrapperMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case "started":
      return { t: "started", pid: typeof o.pid === "number" ? o.pid : null };
    case "output":
      return typeof o.data === "string" ? { t: "output", data: Buffer.from(o.data, "base64") } : null;
    case "text":
      return typeof o.data === "string" ? { t: "text", data: o.data } : null;
    case "exit":
      return {
        t: "exit",
        code: typeof o.code === "number" ? o.code : null,
        signal: typeof o.signal === "string" ? o.signal : null,
      };
    default:
      return null;
  }
}

/** center -> wrapper の 1 行（末尾の改行込み）。 */
export const encodeInput = (data: Buffer): string => `${JSON.stringify({ t: "input", data: data.toString("base64") })}\n`;
export const encodeResize = (cols: number, rows: number): string => `${JSON.stringify({ t: "resize", cols, rows })}\n`;
export const encodeStop = (how?: "close"): string => `${JSON.stringify(how ? { t: "stop", how } : { t: "stop" })}\n`;

/** session に足す agent-messenger の MCP（plugin `messenger` の .mcp.json と同じ npx 起動）の版。 */
export const MESSENGER_VERSION = "0.12.3";

/** --mcp-config 内の agent-messenger の entry 名（user scope の `agent-messenger` と衝突させない別名）。 */
export const MESSENGER_SERVER_KEY = "bantou-messenger";

/** --mcp-config 内の外部記憶の entry 名（tool は mcp__memory__*）。 */
export const MEMORY_SERVER_KEY = "memory";

/** 旧版で外部記憶の token を claude の env に渡していた変数名（今は使わない。継承分を消すためだけに残す）。 */
export const MEMORY_TOKEN_ENV = "BANTOU_MEMORY_TOKEN";

/** --mcp-config 内の bantou 窓口の entry 名（tool は mcp__bantou__*）。 */
export const BANTOU_SERVER_KEY = "bantou";

export const DEFAULT_COLS = 120;
export const DEFAULT_ROWS = 40;

/** wrapper 自身の引数（`--` の前まで）。 */
export function buildWrapperPrefix(opts: { cols?: number; rows?: number; stop?: StopStrategy }): string[] {
  return ["--cols", String(opts.cols ?? DEFAULT_COLS), "--rows", String(opts.rows ?? DEFAULT_ROWS), ...wrapperStopArgs(opts.stop)];
}

// claude の MCP の書式は agents/claude/mcp.ts へ移した。remote-control.ts がここから import している（使っていない）ので、名前だけ残す
export { bantouAllowRules, mcpConfigJson } from "./agents/claude/mcp.js";
