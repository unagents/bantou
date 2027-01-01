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

/** host 名を browser と同じ形（小文字、末尾の点なし、IP は 4 つの 10 進）に揃える。読めなければ undefined。 */
function canonicalHost(name: string): string | undefined {
  try {
    return new URL(`http://${name}`).hostname.replace(/\.$/, "") || undefined;
  } catch {
    return undefined;
  }
}

/** source が Web 自身の host を指すか（scheme と port は問わない。`*.` は下の階層の全て）。host 名は browser と同じ形に揃えて比べる。 */
function pointsAt(source: string, hostname: string): boolean {
  const m = /^[a-z]+:\/\/(\*\.)?([^/:]+)/i.exec(source);
  if (!m) return false;
  const named = m[1] ? m[2]!.toLowerCase() : canonicalHost(m[2]!);
  return m[1] ? hostname.endsWith(`.${named}`) : named === undefined || named === hostname;
}

/**
 * Sandbox の page の Content-Security-Policy。埋め込める親は Web の origin だけ。
 * `'self'` と、App が宣言した source のうち Web の host を指す物は除く（残りが無ければ `'none'`）。Sandbox の port の他の path は、前段の中継で Web に届き得る。Web の host は設定の `parentOrigin` で決まる。
 */
export function mcpAppSandboxPolicy(query: unknown, parentOrigin: string): string {
  const parent = canonicalHost(new URL(parentOrigin).hostname)!;
  const policy = hostPolicy(query) ?? buildMcpAppCsp(undefined);
  const own = policy.split("; ").map((d) => {
    const [name, ...words] = d.split(" ");
    const rest = words.filter((w) => w !== "'self'" && !pointsAt(w, parent));
    return [name, ...(rest.length ? rest : ["'none'"])].join(" ");
  });
  return [...own, `frame-ancestors ${parentOrigin}`].join("; ");
}
