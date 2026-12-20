/**
 * bantou の MCP の定義（claude の形。鍵は `${VAR}` の参照）を、codex の `-c mcp_servers.<名>={…}` の value（TOML）にする。
 * codex は `${VAR}` を展開しない。鍵は値のまま argv に出さず、環境変数の名前だけを書く。
 *
 * | 元（claude の形）                          | codex                                                        |
 * | http: headers の値が全体で `${VAR}`        | env_http_headers={"<header>"="VAR"}                          |
 * | http: Authorization が `Bearer ${VAR}`     | bearer_token_env_var="VAR"                                   |
 * | http: 秘密でない既知の header の固定値      | http_headers={"<header>"="値"}                               |
 * | http: それ以外の値（混ざった形・固定値）    | center が値を組み立て、新しい環境変数（BANTOU_CODEX_SECRET_n）に入れて env_http_headers |
 * | stdio: env の値が全体で `${同じ名前}`       | env_vars=["名前"]                                            |
 * | stdio: それ以外の env の値                 | 新しい環境変数に入れ、`/bin/sh -c 'export K="$V"; exec "$0" "$@"'` で包む（値は argv に出ない） |
 * | sse（type が http 以外の url の server）   | 渡せない（codex が持たない）→ skipped                         |
 * | 名前が [A-Za-z0-9_-] 以外、または `-`→`_` で他の名前と重なる | skipped                                  |
 */
import { tomlArray, tomlString, tomlTable } from "./toml.js";

/** center が起こす環境変数（鍵）の名前の接頭。model の shell から外す filter（`BANTOU_*`）に掛かる名前にする。 */
export const CODEX_SECRET_ENV_PREFIX = "BANTOU_CODEX_SECRET_";
/** model の shell へ渡さない環境変数の filter。bantou の鍵（BANTOU_*）と、center の env に在りうる他の鍵（messenger の鍵・claude の親 session の鍵・API の鍵）。 */
export const SHELL_ENV_EXCLUDE_PATTERNS: readonly string[] = ["BANTOU_*", "AGENT_MESSENGER_TOKEN", "CLAUDE_CODE_MESSAGING_TOKEN", "ANTHROPIC_API_KEY"];
export const SHELL_ENV_EXCLUDE_PATTERN = SHELL_ENV_EXCLUDE_PATTERNS[0];

/** bantou が付ける server（default_tools_approval_mode="approve" を付ける）。利用者の MCP には付けない。 */
export const APPROVED_SERVER_NAMES: readonly string[] = ["bantou", "bantou-coordinator", "memory", "openspec", "bantou-messenger"];

/** 値に秘密を含まない、固定で書いてよい header（小文字）。他の固定値は環境変数で渡す。 */
const PLAIN_HEADERS: ReadonlySet<string> = new Set(["x-agent-id", "accept", "user-agent", "content-type"]);

const WHOLE_REF = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BEARER_REF = /^Bearer +\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 中立の MCP 定義（center の mcp-server-def.ts の McpServerDef と同じ形）。 */
export type McpServerDef = Record<string, unknown>;

/** center の物に依る 2 つ（`${VAR}` の展開と、server 名の規則）。引数で渡す。 */
export interface CodexMcpDeps {
  expandEnvRefs(s: string, env: Record<string, string | undefined>): string;
  serverEntryName: RegExp;
  /** server に default_tools_approval_mode="approve" を付けるか。省略 = 名前の一覧（APPROVED_SERVER_NAMES。対話の動き）。worker は permissionPolicy から作る。 */
  approve?(name: string): boolean;
}

export interface CodexMcpResult {
  /** `mcp_servers.<名>` の `<名>` と、その value（TOML）。 */
  servers: { name: string; value: string }[];
  /** 子の env に足す、center が起こした環境変数（名前 → 値）。log・status に出さない。 */
  env: Record<string, string>;
  /** 渡さなかった server（名前と理由。値は入れない）。 */
  skipped: { name: string; reason: string }[];
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** env = 子に渡る環境変数（secretEnv と親の env を合わせた物）。 */
/** codex が bantou の MCP の起動を待つ秒数。 */
export const MCP_STARTUP_TIMEOUT_SEC = 60;

export function toCodexMcp(mcp: Record<string, McpServerDef>, env: Record<string, string | undefined>, deps: CodexMcpDeps): CodexMcpResult {
  const { expandEnvRefs, serverEntryName } = deps;
  const approves = deps.approve ?? ((n: string) => APPROVED_SERVER_NAMES.includes(n));
  const out: CodexMcpResult = { servers: [], env: {}, skipped: [] };
  let n = 0;
  const newVar = (value: string): string => {
    const name = `${CODEX_SECRET_ENV_PREFIX}${n++}`;
    out.env[name] = value;
    return name;
  };
  const seen = new Set<string>();
  for (const [name, def] of Object.entries(mcp)) {
    const skip = (reason: string): void => void out.skipped.push({ name, reason });
    if (!serverEntryName.test(name)) {
      skip("名前に使えない文字がある");
      continue;
    }
    const tool = name.replace(/-/g, "_");
    if (seen.has(tool)) {
      skip("道具の名前（- を _ にした形）が他の server と重なる");
      continue;
    }
    // 展開する時、参照先が無い変数は空にせず断る
    const missing = (v: string): boolean => [...v.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g)].some((m) => m[2] === undefined && env[m[1]] === undefined);
    const approve = approves(name) ? [["default_tools_approval_mode", tomlString("approve")] as [string, string]] : [];
    const isStdio = def.type === undefined || def.type === "stdio";
    if (isStdio) {
      if (typeof def.command !== "string" || def.command === "") {
        skip("command が無い");
        continue;
      }
      const args = Array.isArray(def.args) ? def.args.filter((a): a is string => typeof a === "string") : [];
      const envEntries = isRec(def.env) ? Object.entries(def.env).filter((e): e is [string, string] => typeof e[1] === "string") : [];
      const passNames: string[] = [];
      const exports: [string, string][] = [];
      let bad: string | null = null;
      for (const [k, v] of envEntries) {
        if (!ENV_NAME.test(k)) {
          bad = "env の名前に使えない文字がある";
          break;
        }
        const whole = WHOLE_REF.exec(v);
        if (whole && whole[1] === k && env[k] !== undefined) passNames.push(k);
        else if (whole && env[whole[1]] !== undefined) exports.push([k, whole[1]]);
        else if (missing(v)) {
          bad = "env が参照する環境変数が無い";
          break;
        } else exports.push([k, newVar(expandEnvRefs(v, env))]);
      }
      if (bad) {
        skip(bad);
        continue;
      }
      let command = def.command;
      let argv = args;
      if (exports.length > 0) {
        // 包みの shell が読む変数（元の値を持つ環境変数）も子に渡す。渡さないと空になる（codex は stdio の server に env_vars の物だけ渡す）
        for (const [, v] of exports) if (!passNames.includes(v)) passNames.push(v);
        const script = `${exports.map(([k, v]) => `export ${k}="$${v}"`).join("; ")}; exec "$0" "$@"`;
        argv = ["-c", script, def.command, ...args];
        command = "/bin/sh";
      }
      const fields: [string, string][] = [["command", tomlString(command)], ["args", tomlArray(argv.map(tomlString))]];
      if (passNames.length > 0) fields.push(["env_vars", tomlArray(passNames.map(tomlString))]);
      out.servers.push({ name, value: tomlTable([...fields, ...approve]) });
      seen.add(tool);
      continue;
    }
    if (def.type !== "http") {
      skip(`type ${String(def.type)} は codex が持たない（http と stdio だけ）`);
      continue;
    }
    if (typeof def.url !== "string" || def.url === "") {
      skip("url が無い");
      continue;
    }
    const headers = isRec(def.headers) ? Object.entries(def.headers).filter((e): e is [string, string] => typeof e[1] === "string") : [];
    let bearer: string | undefined;
    const envHeaders: [string, string][] = [];
    const plain: [string, string][] = [];
    let bad: string | null = null;
    for (const [h, v] of headers) {
      const b = BEARER_REF.exec(v);
      const whole = WHOLE_REF.exec(v);
      if (h.toLowerCase() === "authorization" && b && env[b[1]] !== undefined && bearer === undefined) bearer = b[1];
      else if (whole && env[whole[1]] !== undefined) envHeaders.push([h, tomlString(whole[1])]);
      else if (!v.includes("${") && PLAIN_HEADERS.has(h.toLowerCase())) plain.push([h, tomlString(v)]);
      else if (missing(v)) {
        bad = "header が参照する環境変数が無い";
        break;
      } else envHeaders.push([h, tomlString(newVar(expandEnvRefs(v, env)))]);
    }
    if (bad) {
      skip(bad);
      continue;
    }
    // codex の MCP の起動の待ち（既定 30 秒）は、重い host で足りなかった（接続が間に合わず道具が消えた）。60 秒にする
    const fields: [string, string][] = [["url", tomlString(def.url)], ["startup_timeout_sec", String(MCP_STARTUP_TIMEOUT_SEC)]];
    if (bearer) fields.push(["bearer_token_env_var", tomlString(bearer)]);
    if (envHeaders.length) fields.push(["env_http_headers", tomlTable(envHeaders, true)]);
    if (plain.length) fields.push(["http_headers", tomlTable(plain, true)]);
    out.servers.push({ name, value: tomlTable([...fields, ...approve]) });
    seen.add(tool);
  }
  return out;
}
