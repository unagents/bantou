// 偽の agent が、bantou の session の MCP の道具 session_resession を実際に呼ぶ（smoke test 用）。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** headers の値の `${VAR}` を env で展開する。 */
export const expandHeaders = (h, env = process.env) => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k, String(v).replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, n) => env[n] ?? "")]));

/** session_resession を呼び、返り値の text を返す。 */
export async function callResession(url, headers, handoff) {
  const c = new Client({ name: "fake-agent", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  try {
    const r = await c.callTool({ name: "session_resession", arguments: { handoff } });
    return { isError: !!r.isError, text: r.content?.[0]?.text ?? "" };
  } finally {
    await c.close().catch(() => {});
  }
}
