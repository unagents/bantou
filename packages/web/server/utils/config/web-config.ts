import { readFileSync, statSync } from "node:fs";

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
 *               "proxyKey": "<key>", "certsUrl": "<url>" }                           // 欠けると守りが 500 で止める（certsUrl は任意）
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
}

export class WebConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebConfigError";
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const TOP_KEYS = new Set(["center", "listen", "guard"]);
const CENTER_KEYS = new Set(["url", "token"]);
const LISTEN_KEYS = new Set(["host", "port"]);
/** listen.host を省いた時の待ち受け（外へ開かない） */
export const DEFAULT_LISTEN_HOST = "127.0.0.1";
/** center の http の Bearer token の最小長（packages/center の MIN_TOKEN_LEN に合わせる） */
export const MIN_CENTER_TOKEN_LEN = 12;

const GUARD_KEYS = new Set(["team", "aud", "allowedEmails", "proxyKey", "certsUrl"]);

function unknownKeys(o: Record<string, unknown>, known: Set<string>, where: string): void {
  for (const k of Object.keys(o)) {
    if (!known.has(k)) throw new WebConfigError(`config の file の ${where}${k}: 知らない項目`);
  }
}

function optStr(o: Record<string, unknown>, k: string, where: string): string | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new WebConfigError(`config の file の ${where}${k}: 文字列で書く`);
  return v;
}

function reqStr(o: Record<string, unknown>, k: string, where: string): string {
  const v = optStr(o, k, where);
  if (v === undefined || v.trim() === "") throw new WebConfigError(`config の file の ${where}${k}: 必須（空でない文字列で書く）`);
  return v;
}

/** file の中身（JSON の値）を検証して WebConfig にする。投げるのは WebConfigError だけ。 */
export function parseWebConfig(json: unknown, path: string): WebConfig {
  if (!isObj(json)) throw new WebConfigError("config の file: JSON のオブジェクトで書く");
  unknownKeys(json, TOP_KEYS, "");

  if (!isObj(json.center)) throw new WebConfigError("config の file の center: 必須（url と token を持つオブジェクトで書く）");
  unknownKeys(json.center, CENTER_KEYS, "center.");
  const url = reqStr(json.center, "url", "center.").trim();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new WebConfigError("config の file の center.url: URL として読めない");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new WebConfigError("config の file の center.url: http か https の URL で書く");
  if (u.username !== "" || u.password !== "") throw new WebConfigError("config の file の center.url: URL に user・password を入れない（token は center.token に書く）");
  const token = reqStr(json.center, "token", "center.");
  if (token.length < MIN_CENTER_TOKEN_LEN) {
    throw new WebConfigError(`config の file の center.token: ${MIN_CENTER_TOKEN_LEN} 文字以上で書く`);
  }

  if (!isObj(json.listen)) throw new WebConfigError("config の file の listen: 必須（port を持つオブジェクトで書く）");
  unknownKeys(json.listen, LISTEN_KEYS, "listen.");
  const hostIn = optStr(json.listen, "host", "listen.");
  if (hostIn !== undefined && hostIn.trim() === "") throw new WebConfigError("config の file の listen.host: 空にしない");
  const port = json.listen.port;
  if (port === undefined) throw new WebConfigError("config の file の listen.port: 必須");
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WebConfigError("config の file の listen.port: 1〜65535 の整数で書く");
  }
  const listen = { host: hostIn?.trim() ?? DEFAULT_LISTEN_HOST, port };

  const guardEnv: Record<string, string | undefined> = {};
  if (json.guard !== undefined) {
    if (!isObj(json.guard)) throw new WebConfigError("config の file の guard: オブジェクトで書く");
    unknownKeys(json.guard, GUARD_KEYS, "guard.");
    guardEnv.CF_TEAM = optStr(json.guard, "team", "guard.");
    guardEnv.CF_AUD = optStr(json.guard, "aud", "guard.");
    guardEnv.PROXY_KEY = optStr(json.guard, "proxyKey", "guard.");
    guardEnv.WEB_CF_CERTS_URL = optStr(json.guard, "certsUrl", "guard.");
    const emails = json.guard.allowedEmails;
    if (emails !== undefined) {
      if (!Array.isArray(emails) || emails.some((e) => typeof e !== "string")) {
        throw new WebConfigError("config の file の guard.allowedEmails: 文字列の配列で書く");
      }
      guardEnv.ALLOWED_EMAILS = (emails as string[]).join(",");
    }
  }
  return { path, center: { url, token }, listen, guardEnv };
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
  env.NITRO_HOST = config.listen.host;
  env.NITRO_PORT = String(config.listen.port);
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
