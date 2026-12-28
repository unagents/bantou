/**
 * test 用の偽の Gitea（node:http、127.0.0.1 の空き port）。project-repo の test が使う。
 * 応答の形は Gitea の source（tag v1.22.6 と v28.5.0）の逐語に合わせた物。`legacy` = true で v1.22.6 の文、false で v28.5.0 の文。
 * 値はどれも偽物（本物の秘密の値は置かない）。
 */
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import type { AddressInfo } from "node:net";

export interface FakeUser {
  password: string;
  /** TOTP を使う account の、今通るコード（1 回使うと消える）。 */
  otp?: string;
  /** security key・passkey を登録した account。 */
  webauthn?: boolean;
}
export interface FakeRepo {
  owner: string;
  name: string;
  private: boolean;
  empty: boolean;
  default_branch: string;
}
export interface FakeRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}
export interface FakeGitea {
  url: string;
  host: string;
  requests: FakeRequest[];
  users: Record<string, FakeUser>;
  tokens: { id: number; name: string; sha1: string; user: string; scopes: string[] }[];
  /** org → { 入っている利用者 → リポジトリを作れるか }。 */
  orgs: Record<string, Record<string, boolean>>;
  repos: FakeRepo[];
  opts: {
    version: string;
    /** v1.22.6 の文で答える（false = v28.5.0）。 */
    legacy: boolean;
    /** password での API の認証を止めた設置。 */
    basicDisabled: boolean;
    /** /api/v1/version が返す物を変える: html = Gitea でない設置、redirect = 別の所へ転送。 */
    versionMode: "ok" | "html" | "redirect" | "signin";
    /** token の削除を断る（500）。 */
    refuseDelete: boolean;
    /** GET /user を 500 にする（token を作った後の失敗）。 */
    failUser: boolean;
    /** 1 頁の上限（client の limit より小さくできる）。 */
    maxPage: number;
    /** git の取得に出す bare のリポジトリ（`/<owner>/<name>.git/…` で静的に配る）。 */
    gitDirs: Record<string, string>;
    /** true = gitDirs を本物の git の smart HTTP（`git http-backend`）で配る（送信も受ける）。false = 静的に配る（取得だけ）。 */
    smartGit?: boolean;
  };
  close(): Promise<void>;
}

const TOKEN_BYTES = "0123456789abcdef";
let seq = 0;
// token の id は使い回さない（本物の Gitea と同じ。消した後に同じ id を配ると、差し替えの判定が狂う）
let tokenSeq = 100;
/** 偽の token（40 桁の 16 進。見て偽物と分かる形）。 */
const fakeSha = (): string => {
  seq++;
  return `fa4e${String(seq).padStart(4, "0")}${Array.from({ length: 32 }, (_, i) => TOKEN_BYTES[(i * 7 + seq) % 16]).join("")}`;
};

export async function startFakeGitea(): Promise<FakeGitea> {
  const g: FakeGitea = {
    url: "",
    host: "",
    requests: [],
    users: {},
    tokens: [],
    orgs: {},
    repos: [],
    opts: { version: "28.5.0", legacy: false, basicDisabled: false, versionMode: "ok", refuseDelete: false, failUser: false, maxPage: 50, gitDirs: {} },
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
  const send = (res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  const err = (res: ServerResponse, status: number, message: string): void => send(res, status, { message, url: `${g.url}/api/swagger` });
  const repoJson = (r: FakeRepo) => ({ id: 1, owner: { login: r.owner, username: r.owner }, name: r.name, full_name: `${r.owner}/${r.name}`, private: r.private, empty: r.empty, default_branch: r.default_branch });
  const page = <T>(url: URL, all: T[]): T[] => {
    const limit = Math.min(Number(url.searchParams.get("limit") ?? "30") || 30, g.opts.maxPage);
    const p = Math.max(Number(url.searchParams.get("page") ?? "1") || 1, 1);
    return all.slice((p - 1) * limit, p * limit);
  };

  /** 認証（services/auth/basic.go の順）。投げる文字列 = 401 の理由。 */
  function auth(req: IncomingMessage): { user: string; basic: boolean } | null {
    const h = req.headers.authorization ?? "";
    const [scheme, value = ""] = h.split(" ", 2);
    if (scheme.toLowerCase() === "token" || scheme.toLowerCase() === "bearer") {
      const t = g.tokens.find((x) => x.sha1 === value);
      return t ? { user: t.user, basic: false } : null;
    }
    if (scheme.toLowerCase() !== "basic") return null;
    const decoded = Buffer.from(value, "base64").toString("utf8");
    const i = decoded.indexOf(":");
    const uname = i < 0 ? decoded : decoded.slice(0, i);
    const passwd = i < 0 ? "" : decoded.slice(i + 1);
    // password の欄が token（Basic として通る）
    const t = g.tokens.find((x) => x.sha1 === passwd);
    if (t) return { user: t.user, basic: true };
    if (g.opts.basicDisabled) return null;
    const u = g.users[uname];
    const generic = "invalid username, password or token";
    if (!u || u.password !== passwd) throw g.opts.legacy ? `user does not exist [uid: 0, name: ${uname}]` : generic;
    if (u.webauthn) throw g.opts.legacy ? "Basic authorization is not allowed while webAuthn enrolled" : "basic authorization is not allowed while WebAuthn enrolled";
    if (u.otp !== undefined) {
      if (req.headers["x-gitea-otp"] !== u.otp) throw g.opts.legacy ? "invalid provided OTP" : generic;
      u.otp = `used-${u.otp}`; // 1 コード 1 回
    }
    return { user: uname, basic: true };
  }

  /** smart HTTP: 本物の `git http-backend`（CGI）に渡す。認証を通った要求だけ（REMOTE_USER が在ると送信も受ける）。 */
  function smartGit(req: IncomingMessage, res: ServerResponse, url: URL, dir: string, rest: string, user: string, raw: Buffer): void {
    const child = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env.PATH ?? "",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_PROJECT_ROOT: dirname(dir),
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: `/${basename(dir)}/${rest}`,
        REQUEST_METHOD: req.method ?? "GET",
        QUERY_STRING: url.search.replace(/^\?/, ""),
        CONTENT_TYPE: String(req.headers["content-type"] ?? ""),
        CONTENT_LENGTH: String(raw.length),
        REMOTE_USER: user,
        REMOTE_ADDR: "127.0.0.1",
        ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"]) } : {}),
        ...(req.headers["git-protocol"] ? { GIT_PROTOCOL: String(req.headers["git-protocol"]) } : {}),
      },
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.on("error", () => { if (!res.headersSent) send(res, 500); });
    child.on("close", () => {
      if (res.headersSent) return;
      const all = Buffer.concat(out);
      const crlf = all.indexOf("\r\n\r\n");
      const lf = all.indexOf("\n\n");
      const cut = crlf >= 0 && (lf < 0 || crlf < lf) ? { at: crlf, len: 4 } : { at: lf, len: 2 };
      if (cut.at < 0) { send(res, 500); return; }
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of all.subarray(0, cut.at).toString("utf8").split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === "status") status = Number(v.split(" ")[0]) || 200;
        else headers[k] = v;
      }
      res.writeHead(status, headers);
      res.end(all.subarray(cut.at + cut.len));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(raw);
  }

  function serveGit(req: IncomingMessage, res: ServerResponse, path: string, url: URL, raw: Buffer): boolean {
    const m = /^\/([^/]+)\/([^/]+)\.git\/(.*)$/.exec(path);
    if (!m) return false;
    const dir = g.opts.gitDirs[`${m[1]}/${m[2]}`];
    if (!dir) { send(res, 404); return true; }
    let who: { user: string } | null = null;
    try { who = auth(req); } catch { who = null; }
    if (!who) { res.writeHead(401, { "www-authenticate": 'Basic realm="Gitea"' }); res.end(); return true; }
    if (g.opts.smartGit === true) { smartGit(req, res, url, dir, m[3], who.user, raw); return true; }
    const file = normalize(join(dir, m[3]));
    if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) { send(res, 404); return true; }
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(readFileSync(file));
    return true;
  }

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const path = url.pathname;
      const raw = Buffer.concat(chunks);
      const body = raw.toString("utf8");
      g.requests.push({ method: req.method ?? "", path, headers: req.headers, body });
      try {
        handle(req, res, url, path, body, raw);
      } catch (e) {
        send(res, 500, { message: String(e) });
      }
    });
  });

  function handle(req: IncomingMessage, res: ServerResponse, url: URL, path: string, body: string, raw: Buffer): void {
    if (serveGit(req, res, path, url, raw)) return;
    if (path === "/api/v1/version") {
      if (g.opts.versionMode === "html") { res.writeHead(404, { "content-type": "text/html" }); res.end("<html>not found</html>"); return; }
      if (g.opts.versionMode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" }); res.end(); return; }
      if (g.opts.versionMode === "signin") return err(res, 403, "Only signed in user is allowed to call APIs.");
      return send(res, 200, { version: g.opts.version });
    }
    if (!path.startsWith("/api/v1/")) { res.writeHead(404, { "content-type": "text/html" }); res.end("<html>not found</html>"); return; }
    let who: { user: string; basic: boolean } | null;
    try {
      who = auth(req);
    } catch (reason) {
      return err(res, 401, String(reason));
    }
    const json = (): Record<string, unknown> => (body ? (JSON.parse(body) as Record<string, unknown>) : {});
    let m: RegExpExecArray | null;

    if ((m = /^\/api\/v1\/users\/([^/]+)\/tokens(?:\/(\d+))?$/.exec(path))) {
      const target = decodeURIComponent(m[1]);
      if (!(target in g.users)) return err(res, 404, "user does not exist");
      // reqSelfOrAdmin → reqBasicOrRevProxyAuth の順
      if (!who || who.user !== target) return err(res, 403, "doer should be the site admin or be same as the contextUser");
      if (!who.basic) return err(res, 401, "auth required");
      if (req.method === "POST" && !m[2]) {
        const b = json();
        if (g.tokens.some((t) => t.user === target && t.name === b.name)) return err(res, 400, "access token name has been used already");
        const t = { id: (tokenSeq += 1), name: String(b.name), sha1: fakeSha(), user: target, scopes: (b.scopes as string[]) ?? [] };
        g.tokens.push(t);
        return send(res, 201, { id: t.id, name: t.name, sha1: t.sha1, token_last_eight: t.sha1.slice(-8), scopes: t.scopes });
      }
      if (req.method === "DELETE" && m[2]) {
        if (g.opts.refuseDelete) return err(res, 500, "delete refused");
        const i = g.tokens.findIndex((t) => t.id === Number(m![2]) && t.user === target);
        if (i < 0) return err(res, 404, "not found");
        g.tokens.splice(i, 1);
        res.writeHead(204);
        res.end();
        return;
      }
    }
    if (!who) return err(res, 401, "token is required");
    const me = who.user;
    if (path === "/api/v1/user" && req.method === "GET") return g.opts.failUser ? err(res, 500, "boom") : send(res, 200, { id: 1, login: me, username: me });
    const myOrgs = Object.keys(g.orgs).filter((o) => me in g.orgs[o]);
    if (path === "/api/v1/user/orgs") return send(res, 200, page(url, myOrgs.map((o) => ({ id: 1, name: o, username: o }))));
    if ((m = /^\/api\/v1\/users\/([^/]+)\/orgs\/([^/]+)\/permissions$/.exec(path))) {
      const org = g.orgs[decodeURIComponent(m[2])];
      if (!org || !(me in org)) return err(res, 404, "not found");
      return send(res, 200, { is_owner: false, is_admin: false, can_write: true, can_read: true, can_create_repository: org[me] });
    }
    if (path === "/api/v1/user/repos" && req.method === "GET") return send(res, 200, page(url, g.repos.filter((r) => r.owner === me).map(repoJson)));
    if ((m = /^\/api\/v1\/orgs\/([^/]+)\/repos$/.exec(path)) && req.method === "GET") {
      const org = decodeURIComponent(m[1]);
      if (!(org in g.orgs)) return err(res, 404, "not found");
      return send(res, 200, page(url, g.repos.filter((r) => r.owner === org).map(repoJson)));
    }
    if (req.method === "POST" && (path === "/api/v1/user/repos" || (m = /^\/api\/v1\/orgs\/([^/]+)\/repos$/.exec(path)))) {
      const owner = path === "/api/v1/user/repos" ? me : decodeURIComponent(m![1]);
      if (owner !== me) {
        const org = g.orgs[owner];
        if (!org) return err(res, 404, "not found");
        if (org[me] !== true) return err(res, 403, "Given user is not allowed to create repository in organization.");
      }
      const b = json();
      if (g.repos.some((r) => r.owner === owner && r.name.toLowerCase() === String(b.name).toLowerCase())) return err(res, 409, "The repository with the same name already exists.");
      const r: FakeRepo = { owner, name: String(b.name), private: b.private === true, empty: true, default_branch: "main" };
      g.repos.push(r);
      return send(res, 201, repoJson(r));
    }
    return err(res, 404, "not found");
  }

  // port を開けない環境（sandbox）では、待ち続けずに理由つきで落とす
  await new Promise<void>((r, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => r()); });
  const port = (server.address() as AddressInfo).port;
  g.host = `127.0.0.1:${port}`;
  g.url = `http://${g.host}`;
  return g;
}
