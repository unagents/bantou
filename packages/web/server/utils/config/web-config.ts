import { readFileSync, statSync } from "node:fs";
import { checkMcpAppSandbox, checkWebConfig, DEFAULT_LISTEN_HOST, MIN_CENTER_TOKEN_LEN } from "../../../bin/web-config-check.mjs";

/**
 * 起動時の config の file（env `BANTOU_WEB_CONFIG` が指す JSON）。bin の `--config <path>` がこの env に入れる。
 * 指定があれば、つなぐ先・待ち受け・守りの値はこの file だけから決める（CENTER_URL・HOST・PORT・NITRO_HOST・NITRO_PORT・
 * CF_TEAM などの env と WEB_SETTINGS_FILE は読まない）。env が空白だけの時は「指定無し」にせず、誤りとして扱う。
 * center.token は center の決まり（MIN_TOKEN_LEN）に合わせて 12 文字以上。
 * 指定が無ければ、今までどおり env を読む（e2e と手順書を壊さない為）。
 *
 * {
 *   "center": { "url": "https://center.example.invalid/mcp", "token": "<token>" },   // 必須
 *   "listen": { "host": "127.0.0.1", "port": 3000 },                                 // 必須（port 必須、host の既定 127.0.0.1）
 *   "guard":  { "team": "<team>", "aud": "<aud>", "allowedEmails": ["a@example.invalid"],
 *               "proxyKey": "<key>", "certsUrl": "<url>" },                          // 欠けると守りが 500 で止める（certsUrl は任意）
 *   "mcpAppSandbox": { "url": "https://<Web の host>:8443/mcp-app-sandbox", "parentOrigin": "https://<Web の host>", "port": 3001 } // 任意（外の Worker が配る時は port の代わりに "external": true）。無ければ MCP App を表示しない
 * }
 *
 * error の文は「どの項目がどう誤りか」だけを書き、値（token・鍵）は出さない。
 */
export const WEB_CONFIG_ENV = "BANTOU_WEB_CONFIG";

export interface WebConfig {
  readonly path: string;
  readonly center: { readonly url: string; readonly token: string };
  readonly listen: { readonly host: string; readonly port: number };
  /** 守りの値を env の形（CF_TEAM など）にした物。loadGuardConfig がそのまま検証する（欠けは 500） */
  readonly guardEnv: Readonly<Record<string, string | undefined>>;
  readonly mcpAppSandbox?: McpAppSandboxConfig;
}

/** MCP Apps の Sandbox の origin（docs/design/mcp-apps-web-settings.md 3 章）。 */
export interface McpAppSandboxConfig {
  readonly url: string;
  readonly parentOrigin: string;
  /** 待ち受ける port。無い時は、外（Cloudflare の Worker）が page を配る。 */
  readonly port?: number;
}

export class WebConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebConfigError";
  }
}

export { DEFAULT_LISTEN_HOST, MIN_CENTER_TOKEN_LEN };

/** file の中身（JSON の値）を検証して WebConfig にする（検査は bin と共有）。誤りは項目ごとの文を改行でつないだ WebConfigError。 */
export function parseWebConfig(json: unknown, path: string): WebConfig {
  const r = checkWebConfig(json);
  if (r.errors.length > 0 || !r.config) throw new WebConfigError(r.errors.join("\n"));
  return { path, ...r.config };
}

export interface LoadOptions {
  warn?: (message: string) => void;
}

/** path の file を読んで検証する。他人（group・other）から読める時は警告を出す（値は出さない）。 */
export function readWebConfigFile(path: string, opts: LoadOptions = {}): WebConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unknown";
    throw new WebConfigError(`config の file を読めない（${code}）: ${path}`);
  }
  try {
    const mode = statSync(path).mode;
    if ((mode & 0o077) !== 0) {
      (opts.warn ?? console.warn)(
        `[config] config の file が持ち主の他からも読める（mode ${(mode & 0o777).toString(8)}）。chmod 600 にする: ${path}`,
      );
    }
  } catch {
    // 読めた後に消えた等: 権限の警告だけを省く
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WebConfigError(`config の file が JSON として読めない: ${path}`);
  }
  return parseWebConfig(json, path);
}

/** env に BANTOU_WEB_CONFIG が在れば読む。無い・空の文字なら undefined（今までの env を使う）。空白だけは誤り。 */
export function webConfigFromEnv(env: NodeJS.ProcessEnv = process.env, opts: LoadOptions = {}): WebConfig | undefined {
  const raw = env[WEB_CONFIG_ENV];
  if (raw === undefined || raw === "") return undefined;
  const path = raw.trim();
  if (path === "") throw new WebConfigError(`${WEB_CONFIG_ENV} が空白だけ（config の file の path を書くか、env を消す）`);
  return readWebConfigFile(path, opts);
}

/** config の file の listen を、Nitro の node-server が読む env に置く。HOST・PORT は消し、file の値だけが効く様にする。 */
export function applyListenEnv(config: WebConfig, env: NodeJS.ProcessEnv): void {
  delete env.HOST;
  delete env.PORT;
  delete env.NITRO_UNIX_SOCKET; // a socket path would win over host / port
  env.NITRO_HOST = config.listen.host;
  env.NITRO_PORT = String(config.listen.port);
}

/**
 * config の file が誤りの時の待ち受け（bin を通さずに .output/server/index.mjs を起こした時の備え）。
 * env の HOST・PORT・NITRO_HOST・NITRO_PORT・NITRO_UNIX_SOCKET は読まず、127.0.0.1 の既定の port（3000）だけにする。守りが全要求を拒む。
 */
export function applyBrokenConfigListenEnv(env: NodeJS.ProcessEnv): void {
  delete env.HOST;
  delete env.PORT;
  delete env.NITRO_PORT;
  delete env.NITRO_UNIX_SOCKET;
  env.NITRO_HOST = DEFAULT_LISTEN_HOST;
}

let cached: { config: WebConfig | undefined } | undefined;
let cachedError: WebConfigError | undefined;

/** process で 1 度だけ読む。誤りは毎回同じ WebConfigError を投げる（log は 1 度だけ）。 */
export function getWebConfig(env: NodeJS.ProcessEnv = process.env): WebConfig | undefined {
  if (cachedError) throw cachedError;
  if (cached) return cached.config;
  try {
    cached = { config: webConfigFromEnv(env) };
    return cached.config;
  } catch (e) {
    cachedError = e instanceof WebConfigError ? e : new WebConfigError("config の file を読めない");
    console.error(`[config] ${cachedError.message}`);
    throw cachedError;
  }
}

/**
 * Sandbox の設定と待ち受けの host。config の file が在ればその値だけ、無ければ env の `MCP_APP_SANDBOX`（同じ形の JSON。試験用）。
 * 無い時は undefined。env の誤りは投げる（file の誤りは getWebConfig が投げる）。
 */
export function mcpAppSandboxConfig(env: NodeJS.ProcessEnv = process.env): (McpAppSandboxConfig & { host: string }) | undefined {
  const file = getWebConfig(env);
  if (file) return file.mcpAppSandbox && { ...file.mcpAppSandbox, host: file.listen.host };
  if (!env.MCP_APP_SANDBOX) return undefined;
  const errors: string[] = [];
  let json: unknown;
  try {
    json = JSON.parse(env.MCP_APP_SANDBOX);
  } catch {
    throw new WebConfigError("MCP_APP_SANDBOX: JSON として読めない");
  }
  const c = checkMcpAppSandbox(json, undefined, (m: string) => void errors.push(m)) as McpAppSandboxConfig | undefined;
  if (errors.length > 0 || !c) throw new WebConfigError(errors.join("\n"));
  return { ...c, host: DEFAULT_LISTEN_HOST };
}
