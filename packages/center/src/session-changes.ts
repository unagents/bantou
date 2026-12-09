import type { SchemaDiscovery } from "@agent-hand/bantou-protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, type StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { withSchemaSource } from "./schema-server.js";

const requirementList = z.object({
  requirements: z.array(z.object({ change: z.string().optional(), title: z.string().nullish(), status: z.unknown().optional() })),
});

/** The derived requirement statuses the OpenSpec list returns, in the order one change's status is chosen: any doing wins, done only when all are done. */
export const CHANGE_STATUSES = ["doing", "plan", "todo", "done"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

export type SessionChange = { name: string; title?: string };
export type SessionChangeWithStatus = SessionChange & { status?: ChangeStatus };

const isChangeStatus = (value: unknown): value is ChangeStatus => (CHANGE_STATUSES as readonly unknown[]).includes(value);

/** One status for a change from its requirements' statuses (doing > plan > todo > done). Unknown values are left out; none known → undefined. */
export function changeStatusOf(statuses: unknown[]): ChangeStatus | undefined {
  const known = statuses.filter(isChangeStatus);
  return CHANGE_STATUSES.find((status) => known.includes(status));
}

/** Change names in list order, with the request (requirement) title when the list returns one, and the change's status. A requirement with no change is not a change; the same change is kept once. */
function changesOf(requirements: { change?: string; title?: string | null; status?: unknown }[]): SessionChangeWithStatus[] {
  const changes = new Map<string, SessionChange & { statuses: unknown[] }>();
  for (const { change, title, status } of requirements) {
    if (!change) continue;
    const entry = changes.get(change) ?? { name: change, statuses: [] };
    // The request title is the first non-empty title among the requirements of the change.
    if (title && !entry.title) entry.title = title;
    entry.statuses.push(status);
    changes.set(change, entry);
  }
  return [...changes.values()].map(({ statuses, ...change }) => {
    const status = changeStatusOf(statuses);
    return status ? { ...change, status } : change;
  });
}

/** The changes of a session (name and title), without the status. */
export async function listSessionChanges(
  session: string,
  options: { url?: string; schema?: SchemaDiscovery; fetch?: StreamableHTTPClientTransportOptions["fetch"] },
): Promise<SessionChange[]> {
  return (await listSessionChangesWithStatus(session, options)).map(({ status: _status, ...change }) => change);
}

/** The changes of a session with each change's status (absent when the list gives no known status). */
export async function listSessionChangesWithStatus(
  session: string,
  { url, schema, fetch }: { url?: string; schema?: SchemaDiscovery; fetch?: StreamableHTTPClientTransportOptions["fetch"] },
): Promise<SessionChangeWithStatus[]> {
  if (!url) throw new Error("OpenSpec MCP の URL（openspecUrl）が未設定です");

  const client = new Client({ name: "bantou-center", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(withSchemaSource(url, schema?.url)), {
    fetch,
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

/**
 * Asks for the same session made while one is still answering share that answer (each open desktop refreshes the list
 * every 15 s, so without this every refresh is its own OpenSpec MCP connection and `list` call). Nothing is kept after
 * the answer (or failure) arrives: the next ask calls again.
 */
export function coalesceBySession<T>(list: (session: string) => Promise<T>): (session: string) => Promise<T> {
  const inFlight = new Map<string, Promise<T>>();
  return (session) => {
    const running = inFlight.get(session);
    if (running) return running;
    const answer = list(session).finally(() => inFlight.delete(session));
    inFlight.set(session, answer);
    return answer;
  };
}
