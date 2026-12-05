import type { SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { SCHEMA_DISCOVERY_HEADER } from "./schema-server.js";

const listResponse = z.object({
  changes: z.array(z.object({ name: z.string().min(1) })),
});

export type SessionChange = z.infer<typeof listResponse>["changes"][number];

export async function listSessionChanges(
  session: string,
  { url, schema, fetch }: { url?: string; schema?: SchemaDiscovery; fetch?: StreamableHTTPClientTransportOptions["fetch"] },
): Promise<SessionChange[]> {
  if (!url) throw new Error("OpenSpec MCP の URL（openspecUrl）が未設定です");

  const client = new Client({ name: "bantou-center", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch,
    requestInit: { headers: schema ? { [SCHEMA_DISCOVERY_HEADER]: JSON.stringify(schema) } : {} },
  });
  try {
    const result = await (async () => {
      try {
        await client.connect(transport);
        return await client.callTool({ name: "list", arguments: { store: session, artifact: "changes" } });
      } catch (cause) {
        throw new Error("OpenSpec MCP の changes 一覧を取得できません", { cause });
      }
    })();
    if (result.isError) throw new Error("OpenSpec MCP の list がエラーを返しました");

    const content = Array.isArray(result.content) ? result.content.find((entry) => entry.type === "text") : undefined;
    try {
      if (content?.type !== "text") throw new Error("text content is missing");
      return listResponse.parse(JSON.parse(content.text)).changes;
    } catch (cause) {
      throw new Error("OpenSpec MCP の changes 一覧を読み取れません", { cause });
    }
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
