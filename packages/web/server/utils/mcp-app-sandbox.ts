// MCP Apps の Sandbox の応答の policy（docs/design/mcp-apps-web-settings.md 3 章）。検査の規則は desktop の src-tauri/src/mcp_app_sandbox.rs と同じ。

/** packages/ui/api/mcp-app-sandbox-util.ts の buildMcpAppCsp(undefined) と同じ文。 */
const DEFAULT_POLICY =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'self'; object-src 'none'";
const MAX_POLICY_BYTES = 16 * 1024;
const DIRECTIVES = new Set(["default-src", "script-src", "style-src", "img-src", "font-src", "media-src", "connect-src", "frame-src", "base-uri", "object-src"]);

/** Host が組んだ形の policy か。別の header や別の policy、知らない directive、`'unsafe-eval'`、裸の `*` を含む物は受けない。 */
function accepted(policy: string): boolean {
  if (policy.length > MAX_POLICY_BYTES || policy.includes(",") || !/^[\x20-\x7e]*$/.test(policy)) return false;
  const list = policy.split(";").map((d) => d.trim());
  if (list[0] !== "default-src 'none'") return false;
  return list.every((d) => {
    const [name, ...words] = d.split(" ");
    return DIRECTIVES.has(name!) && !words.some((w) => w === "'unsafe-eval'" || w === "*");
  });
}

/** source が Web 自身の host を指すか（port は問わない。`*.` は下の階層の全て）。 */
function pointsAt(source: string, hostname: string): boolean {
  const m = /^[a-z]+:\/\/(\*\.)?([^/:]+)/i.exec(source);
  if (!m) return false;
  const named = m[2]!.toLowerCase();
  return m[1] ? hostname.endsWith(`.${named}`) : hostname === named;
}

/**
 * 応答の Content-Security-Policy。Web 自身を指す source（`'self'` と、App が宣言した Web の host）を除く（残りが無ければ `'none'`）。
 * `host` は要求の Host。読めない時は宣言を全て捨て、既定にする。
 * `sandbox` に allow-same-origin が無いので page は opaque origin で動き、Web の document・cookie・API に届かない。
 */
export function mcpAppSandboxPolicy(query: unknown, host: string | undefined): string {
  const hostname = /^([a-z0-9.-]+?)\.?(?::\d+)?$/i.exec(host ?? "")?.[1]?.toLowerCase();
  const policy = hostname && typeof query === "string" && accepted(query) ? query : DEFAULT_POLICY;
  const own = policy.split(";").map((d) => {
    const [name, ...words] = d.trim().split(" ");
    const rest = words.filter((w) => w !== "'self'" && !(hostname && pointsAt(w, hostname)));
    return [name, ...(rest.length ? rest : ["'none'"])].join(" ");
  });
  return [...own, "frame-ancestors 'self'", "sandbox allow-scripts"].join("; ");
}
