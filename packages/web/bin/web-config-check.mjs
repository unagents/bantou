// config の file（JSON）の中身の検査。bin（server を起こす前）と server（server/utils/config/web-config.ts）が共に使う。
// 誤りは項目ごとに 1 文にして全部を返す。文には値（token・鍵）も、知らない項目の名前も出さない。

/** listen.host を省いた時の待ち受け（外へ開かない） */
export const DEFAULT_LISTEN_HOST = "127.0.0.1";
/** center の http の Bearer token の最小長（packages/center の MIN_TOKEN_LEN に合わせる） */
export const MIN_CENTER_TOKEN_LEN = 12;

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const TOP_KEYS = new Set(["center", "listen", "guard", "mcpAppSandbox"]);
const CENTER_KEYS = new Set(["url", "token"]);
const LISTEN_KEYS = new Set(["host", "port"]);
const GUARD_KEYS = new Set(["team", "aud", "allowedEmails", "proxyKey", "certsUrl"]);

const SANDBOX_KEYS = new Set(["url", "parentOrigin", "port", "external"]);

/** query・fragment・user の無い URL か。https だけ。http は試験用の loopback だけ。 */
function plainUrl(v) {
  if (typeof v !== "string") return undefined;
  let u;
  try {
    u = new URL(v);
  } catch {
    return undefined;
  }
  if (u.href !== v && u.href !== `${v}/`) return undefined;
  if (u.search || u.hash || u.username || u.password || !/^(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?)*\/?$/.test(u.pathname)) return undefined;
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  return u.protocol === "https:" || (u.protocol === "http:" && local) ? u : undefined;
}

/**
 * MCP Apps の Sandbox の設定（docs/design/mcp-apps-web-settings.md 3 章）。`url` = Sandbox の page の公開の URL、`parentOrigin` = Web の公開の
 * origin、`port` = この host で Sandbox だけが待ち受ける port。`external: true` = page は外（Cloudflare の Worker）が配り、待ち受けない（`port` は書かない）。Web と同じ origin は受けない（host が同じなら port を変える）。
 */
export function checkMcpAppSandbox(json, listenPort, err) {
  if (!isObj(json)) return void err("mcpAppSandbox: url・parentOrigin・port を持つオブジェクトで書く");
  const extra = Object.keys(json).filter((k) => !SANDBOX_KEYS.has(k)).length;
  if (extra > 0) err(`mcpAppSandbox の下に知らない項目が ${extra} 個在る`);
  const url = plainUrl(json.url);
  let parent = plainUrl(json.parentOrigin);
  if (parent && parent.pathname !== "/") parent = undefined;
  if (!url) err("mcpAppSandbox.url: https の URL を書く（query を付けない。path は英数字と - _ と拡張子だけ）");
  if (!parent) err("mcpAppSandbox.parentOrigin: https の origin だけを書く（path を付けない）");
  if (url && parent && url.origin === parent.origin) err("mcpAppSandbox.url: parentOrigin と違う origin（host か port）にする");
  const { port, external } = json;
  if (external !== undefined && external !== true) err("mcpAppSandbox.external: true と書くか、項目を消す");
  if (external === true) {
    if (port !== undefined) err("mcpAppSandbox.port: external の時は書かない（待ち受けない）");
    return url && parent ? { url: url.href, parentOrigin: parent.origin } : undefined;
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) err("mcpAppSandbox.port: 1〜65535 の整数で書く");
  else if (port === listenPort) err("mcpAppSandbox.port: listen.port と違う port にする");
  return url && parent ? { url: url.href, parentOrigin: parent.origin, port } : undefined;
}

/**
 * JSON の値を検査する。誤りが在れば { errors: string[] }、無ければ { errors: [], config }。
 * config は { center: { url, token }, listen: { host, port }, guardEnv, mcpAppSandbox? }。
 */
export function checkWebConfig(json) {
  const errors = [];
  const err = (m) => errors.push(`config の file の ${m}`);
  const unknownKeys = (o, known, where) => {
    const n = Object.keys(o).filter((k) => !known.has(k)).length;
    if (n > 0) err(`${where === "" ? "一番上" : where.replace(/\.$/, "") + " の下"}に知らない項目が ${n} 個在る`);
  };
  const optStr = (o, k, where) => {
    const v = o[k];
    if (v === undefined) return undefined;
    if (typeof v !== "string") {
      err(`${where}${k}: 文字列で書く`);
      return undefined;
    }
    return v;
  };
  const reqStr = (o, k, where) => {
    const v = o[k];
    if (v !== undefined && typeof v !== "string") {
      err(`${where}${k}: 文字列で書く`);
      return undefined;
    }
    if (v === undefined || v.trim() === "") {
      err(`${where}${k}: 必須（空でない文字列で書く）`);
      return undefined;
    }
    return v;
  };

  if (!isObj(json)) return { errors: ["config の file: JSON のオブジェクトで書く"] };
  unknownKeys(json, TOP_KEYS, "");

  let url;
  let token;
  if (!isObj(json.center)) err("center: 必須（url と token を持つオブジェクトで書く）");
  else {
    unknownKeys(json.center, CENTER_KEYS, "center.");
    url = reqStr(json.center, "url", "center.")?.trim();
    if (url !== undefined) {
      let u;
      try {
        u = new URL(url);
      } catch {
        err("center.url: URL として読めない");
      }
      if (u && u.protocol !== "http:" && u.protocol !== "https:") err("center.url: http か https の URL で書く");
      else if (u && (u.username !== "" || u.password !== "")) err("center.url: URL に user・password を入れない（token は center.token に書く）");
    }
    token = reqStr(json.center, "token", "center.");
    if (token !== undefined && token.length < MIN_CENTER_TOKEN_LEN) err(`center.token: ${MIN_CENTER_TOKEN_LEN} 文字以上で書く`);
  }

  let listen;
  if (!isObj(json.listen)) err("listen: 必須（port を持つオブジェクトで書く）");
  else {
    unknownKeys(json.listen, LISTEN_KEYS, "listen.");
    const hostIn = optStr(json.listen, "host", "listen.");
    if (hostIn !== undefined && hostIn.trim() === "") err("listen.host: 空にしない");
    const port = json.listen.port;
    if (port === undefined) err("listen.port: 必須");
    else if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) err("listen.port: 1〜65535 の整数で書く");
    listen = { host: hostIn?.trim() || DEFAULT_LISTEN_HOST, port };
  }

  const guardEnv = {};
  if (json.guard !== undefined) {
    if (!isObj(json.guard)) err("guard: オブジェクトで書く");
    else {
      unknownKeys(json.guard, GUARD_KEYS, "guard.");
      guardEnv.CF_TEAM = optStr(json.guard, "team", "guard.");
      guardEnv.CF_AUD = optStr(json.guard, "aud", "guard.");
      guardEnv.PROXY_KEY = optStr(json.guard, "proxyKey", "guard.");
      guardEnv.WEB_CF_CERTS_URL = optStr(json.guard, "certsUrl", "guard.");
      const emails = json.guard.allowedEmails;
      if (emails !== undefined) {
        if (!Array.isArray(emails) || emails.some((e) => typeof e !== "string")) err("guard.allowedEmails: 文字列の配列で書く");
        else guardEnv.ALLOWED_EMAILS = emails.join(",");
      }
    }
  }
  const mcpAppSandbox = json.mcpAppSandbox === undefined ? undefined : checkMcpAppSandbox(json.mcpAppSandbox, listen?.port, err);
  if (errors.length > 0) return { errors };
  return { errors: [], config: { center: { url, token }, listen, guardEnv, ...(mcpAppSandbox ? { mcpAppSandbox } : {}) } };
}
