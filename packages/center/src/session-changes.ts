import type { SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { SCHEMA_DISCOVERY_HEADER } from "./schema-server.js";

const requirementList = z.object({
  requirements: z.array(z.object({ change: z.string().optional(), title: z.string().nullish() })),
});

export type SessionChange = { name: string; title?: string };

/** Change names in list order, with the request (requirement) title when the list returns one. A requirement with no change is not a change; the same change is kept once. */
function changesOf(requirements: { change?: string; title?: string | null }[]): SessionChange[] {
  const changes = new Map<string, SessionChange>();
  for (const { change, title } of requirements) {
    if (!change) continue;
    const entry = changes.get(change) ?? { name: change };
    // The request title is the first non-empty title among the requirements of the change.
    if (title && !entry.title) entry.title = title;
    changes.set(change, entry);
  }
  return [...changes.values()];
}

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
        return await client.callTool({
          name: "list",
          arguments: {
            store: session,
            artifact: "requirement",
            filter: { key: "status", value: "draft", not: true },
          },
        });
      } catch (cause) {
        throw new Error("OpenSpec MCP の requirement 一覧を取得できません", { cause });
      }
    })();
    if (result.isError) throw new Error("OpenSpec MCP の list がエラーを返しました");

    const content = Array.isArray(result.content) ? result.content.find((entry) => entry.type === "text") : undefined;
    try {
      if (content?.type !== "text") throw new Error("text content is missing");
      return changesOf(requirementList.parse(JSON.parse(content.text)).requirements);
    } catch (cause) {
      throw new Error("OpenSpec MCP の requirement 一覧を読み取れません", { cause });
    }
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
