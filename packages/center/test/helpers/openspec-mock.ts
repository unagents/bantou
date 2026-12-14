import assert from "node:assert/strict";
import type { StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type Fetch = NonNullable<StreamableHTTPClientTransportOptions["fetch"]>;

export const url = "http://openspec.example/mcp";

/** OpenSpec MCP が宣言する道具の入力（本物の道具の説明に合わせた物）。 */
export const DEFAULT_TOOLS: Record<string, string[]> = {
  list: ["store", "artifact", "filter"],
  show: ["store", "id", "change", "artifact", "capability"],
  status: ["store", "requirement", "args"],
  schemas: ["store"],
  delete: ["store", "artifact", "id"],
  change: ["store", "operation", "name", "requirement"],
};

export type Answer = { text: string; isError?: boolean } | { drop: true };
export type Handler = (args: Record<string, unknown>) => Answer | Promise<Answer>;

export const json = (value: unknown): Answer => ({ text: JSON.stringify(value) });

/**
 * OpenSpec MCP の mock（fetch の差し替え。session-changes.test.ts と同じ作り）。
 * `tools` = 宣言する道具（名前 → 入力の名前）。`handlers` = 道具ごとの答え。`drop: true` の答えは、送った後に接続が切れる形（fetch が落ちる）。
 */
export function mockOpenspec(handlers: Record<string, Handler>, tools: Record<string, string[]> = DEFAULT_TOOLS) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let toolsListed = 0;
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "GET") return new Response(null, { status: 405 });
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    const { method, id, params } = await request.json();
    if (method === "initialize") {
      return Response.json(
        { jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "openspec-mcp", version: "1" } } },
        { headers: { "mcp-session-id": "mock-session" } },
      );
    }
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") {
      toolsListed++;
      const list = Object.entries(tools).map(([name, inputs]) => ({
        name,
        inputSchema: { type: "object", properties: Object.fromEntries(inputs.map((input) => [input, {}])) },
      }));
      return Response.json({ jsonrpc: "2.0", id, result: { tools: list } });
    }
    assert.equal(method, "tools/call");
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    calls.push({ name: params.name, args });
    const handler = handlers[params.name];
    if (!handler) return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `no handler for ${params.name}` }], isError: true } });
    const answer = await handler(args);
    if ("drop" in answer) throw new TypeError("fetch failed");
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: answer.text }], ...(answer.isError ? { isError: true } : {}) } });
  };
  return {
    fetch,
    calls,
    options: { url, fetch },
    toolsListed: () => toolsListed,
    named: (name: string) => calls.filter((call) => call.name === name),
  };
}
