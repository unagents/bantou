import { buildMcpAppCsp } from "../../../ui/api/mcp-app-sandbox-util";

// MCP Apps の Sandbox の応答の policy（docs/design/mcp-apps-web-settings.md 3 章）。

const MAX_POLICY_BYTES = 16 * 1024;

/**
 * Host（画面側の buildMcpAppCsp）が組んだ文その物だけを受ける。宣言の domain を読み取って同じ builder で組み直し、全体が一致しない物は捨てる。
 * 知らない directive・keyword・scheme、重複、順の違い、余分な空白は、どれも一致しない。
 */
function hostPolicy(query: unknown): string | undefined {
  if (typeof query !== "string" || query.length > MAX_POLICY_BYTES) return undefined;
  const words = new Map(query.split("; ").map((d) => [d.split(" ", 1)[0]!, d.split(" ").slice(1)]));
  const list = (name: string, fixed: number) => (words.get(name) ?? []).slice(fixed);
  const csp = {
    resourceDomains: list("script-src", 2), // 'self' 'unsafe-inline' の後ろ
    connectDomains: list("connect-src", 0),
    frameDomains: list("frame-src", 0),
    baseUriDomains: list("base-uri", 0),
  };
  return buildMcpAppCsp(csp) === query ? query : undefined;
}

/** 要求の Host（守りの checkOrigin が Origin と比べるのと同じ値）の host 名。port と末尾の点を除いた小文字。読めなければ undefined。 */
function hostnameOf(host: string | undefined): string | undefined {
  if (!host || !/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)) return undefined;
  try {
    return new URL(`http://${host}`).hostname.replace(/\.$/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** source が Web 自身の host を指すか（scheme と port は問わない。`*.` は下の階層の全て）。host 名は browser と同じ形に揃えて比べる。 */
function pointsAt(source: string, hostname: string): boolean {
  const m = /^[a-z]+:\/\/(\*\.)?([^/:]+)/i.exec(source);
  if (!m) return false;
  const named = m[1] ? m[2]!.toLowerCase() : hostnameOf(m[2]);
  return m[1] ? hostname.endsWith(`.${named}`) : named === undefined || named === hostname;
}

/**
 * 応答の Content-Security-Policy。Web 自身を指す source（`'self'` と、App が宣言した Web の host）を除く（残りが無ければ `'none'`）。
 * `host` は要求の Host。読めない時は宣言を全て捨て、既定にする。
 * `sandbox` に allow-same-origin が無いので page は opaque origin で動き、Web の document・cookie・API に届かない。
 */
export function mcpAppSandboxPolicy(query: unknown, host: string | undefined): string {
  const hostname = hostnameOf(host);
  const policy = (hostname && hostPolicy(query)) || buildMcpAppCsp(undefined);
  const own = policy.split("; ").map((d) => {
    const [name, ...words] = d.split(" ");
    const rest = words.filter((w) => w !== "'self'" && !(hostname && pointsAt(w, hostname)));
    return [name, ...(rest.length ? rest : ["'none'"])].join(" ");
  });
  return [...own, "frame-ancestors 'self'", "sandbox allow-scripts"].join("; ");
}
