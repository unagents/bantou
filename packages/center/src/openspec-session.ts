import type { SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { withSchemaSource } from "./schema-server.js";

/** center が OpenSpec MCP に 1 回つなぐ時の設定（URL と、schemaSource に入れる center 自身の schema の口）。 */
export type OpenspecOptions = { url?: string; schema?: SchemaDiscovery; fetch?: StreamableHTTPClientTransportOptions["fetch"] };

/**
 * OpenSpec MCP を呼んだ失敗の種類。
 * - unavailable: つなげなかった（何も送っていない）。
 * - lost: 呼び始めた後に接続が切れた・時間切れ（送った可能性がある）。
 * - tool_failed: OpenSpec MCP が失敗を答えた。
 * - bad_answer: 答えを読めない。
 * - not_supported: 道具、または道具の入力が OpenSpec MCP に無い（何も送っていない。`missing` に欠けた物）。
 */
export type OpenspecFailureKind = "unavailable" | "lost" | "tool_failed" | "bad_answer" | "not_supported";

export class OpenspecFailure extends Error {
  readonly kind: OpenspecFailureKind;
  /** not_supported の時だけ: OpenSpec MCP に無い道具（入力が無い時は「道具 (入力 x)」）。 */
  readonly missing: string[];
  readonly tool: string | undefined;

  constructor(kind: OpenspecFailureKind, message: string, extra: { cause?: unknown; missing?: string[]; tool?: string } = {}) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = "OpenspecFailure";
    this.kind = kind;
    this.missing = extra.missing ?? [];
    this.tool = extra.tool;
  }
}

/** 1 回の接続の上で OpenSpec MCP の道具を呼ぶ口。 */
export interface OpenspecSession {
  /** 道具を、有無の確かめなしでそのまま呼ぶ（失敗は SDK の例外のまま）。一覧を取る経路が使う。 */
  callRaw(name: string, args: Record<string, unknown>): Promise<{ text: string | undefined; isError: boolean }>;
  /**
   * 道具を、先に `listTools` で道具と入力の有無を確かめてから呼ぶ。無ければ呼ばずに not_supported（欠けた物つき）。
   * 失敗は OpenspecFailure。成功は text の答え。
   */
  call(name: string, args: Record<string, unknown>): Promise<string>;
}

/** 道具の入力の名前（inputSchema.properties の鍵）。入力の名前を 1 つも宣言しない道具は、入力を判断しない。 */
function inputsOf(tool: { inputSchema?: unknown }): string[] {
  const schema = tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
  return schema?.properties && typeof schema.properties === "object" ? Object.keys(schema.properties) : [];
}

/** SDK の例外を OpenspecFailure にする。OpenSpec MCP が失敗を答えた（時間切れ以外の McpError）のは tool_failed、他（接続の切れ・時間切れ）は lost。 */
function failureOf(tool: string, cause: unknown): OpenspecFailure {
  if (cause instanceof McpError && cause.code !== ErrorCode.RequestTimeout && cause.code !== ErrorCode.ConnectionClosed) {
    return new OpenspecFailure("tool_failed", cause.message, { cause, tool });
  }
  return new OpenspecFailure("lost", `OpenSpec MCP の ${tool} の途中で接続が切れた: ${cause instanceof Error ? cause.message : String(cause)}`, { cause, tool });
}

/**
 * OpenSpec MCP に 1 回つなぎ（connect）、`fn` を呼び、最後に必ず session を終えて閉じる（terminateSession・close）。
 * URL 無しは何もつながずに断る。つなげない時は OpenspecFailure（unavailable、cause = SDK の例外）。
 */
export async function withOpenspecSession<T>(options: OpenspecOptions, fn: (session: OpenspecSession) => Promise<T>): Promise<T> {
  const { url, schema, fetch } = options;
  if (!url) throw new Error("OpenSpec MCP の URL（openspecUrl）が未設定です");

  const client = new Client({ name: "bantou-center", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(withSchemaSource(url, schema?.url)), { fetch });
  try {
    try {
      await client.connect(transport);
    } catch (cause) {
      throw new OpenspecFailure("unavailable", "OpenSpec MCP につなげない", { cause });
    }

    let offered: Promise<Map<string, string[]>> | undefined;
    const toolsOf = (): Promise<Map<string, string[]>> =>
      (offered ??= (async () => {
        const tools = new Map<string, string[]>();
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor ? { cursor } : undefined);
          for (const tool of page.tools) tools.set(tool.name, inputsOf(tool));
          cursor = page.nextCursor;
        } while (cursor);
        return tools;
      })());

    const session: OpenspecSession = {
      async callRaw(name, args) {
        const result = await client.callTool({ name, arguments: args });
        const content = Array.isArray(result.content) ? result.content.find((entry) => entry.type === "text") : undefined;
        return { text: content?.type === "text" ? content.text : undefined, isError: result.isError === true };
      },
      async call(name, args) {
        let tools: Map<string, string[]>;
        try {
          tools = await toolsOf();
        } catch (cause) {
          throw failureOf("tools/list", cause);
        }
        const inputs = tools.get(name);
        if (!inputs) throw new OpenspecFailure("not_supported", `OpenSpec MCP に道具 ${name} が無い`, { missing: [name], tool: name });
        const lacking = inputs.length === 0 ? [] : Object.keys(args).filter((key) => !inputs.includes(key));
        if (lacking.length > 0) {
          throw new OpenspecFailure("not_supported", `OpenSpec MCP の ${name} に入力 ${lacking.join("・")} が無い`, {
            missing: lacking.map((key) => `${name} (入力 ${key})`),
            tool: name,
          });
        }
        let answer: { text: string | undefined; isError: boolean };
        try {
          answer = await session.callRaw(name, args);
        } catch (cause) {
          throw failureOf(name, cause);
        }
        if (answer.isError) throw new OpenspecFailure("tool_failed", answer.text ?? `OpenSpec MCP の ${name} が失敗を答えた`, { tool: name });
        if (answer.text === undefined) throw new OpenspecFailure("bad_answer", `OpenSpec MCP の ${name} の答えに text が無い`, { tool: name });
        return answer.text;
      },
    };
    return await fn(session);
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
