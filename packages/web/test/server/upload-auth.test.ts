import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { AUD, PROXY_KEY, goodClaims, makeKey, sign, startJwks, TEAM } from "./utils/guard/helpers";

// 本物の bantou-web（build 済み）に、分割 upload の口（開始・部分の送信）を JWT 無し・別 Origin・別の利用者・別の session で叩き、全部断られる事を確かめる。
const pkg = fileURLToPath(new URL("../..", import.meta.url));
const nuxtBin = () => {
  const pj = createRequire(import.meta.url).resolve("nuxt/package.json");
  return resolve(dirname(pj), (JSON.parse(readFileSync(pj, "utf8")) as { bin: Record<string, string> }).bin.nuxt);
};
const freePort = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });

const PNG10 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2)]);

describe("分割 upload の口の認証", () => {
  let jwks: Awaited<ReturnType<typeof startJwks>>;
  let child: ChildProcess;
  let center: Server;
  let dir = "";
  let base = "";
  let port = 0;
  const key = makeKey("auth-kid");
  const alice = () => sign(key, goodClaims({ email: "alice@example.test" }));
  const bob = () => sign(key, goodClaims({ email: "bob@example.test" }));
  const outsider = () => sign(key, goodClaims({ email: "mallory@example.test" }));

  const call = (path: string, o: { jwt?: string | null; origin?: string | null; proxy?: boolean; body?: string | Uint8Array; type?: string } = {}) => {
    const h: Record<string, string> = { "content-type": o.type ?? "application/json" };
    if (o.proxy !== false) h["x-bantou-proxy-key"] = PROXY_KEY;
    if (o.jwt !== null) h["cf-access-jwt-assertion"] = o.jwt ?? alice();
    if (o.origin !== null) h.origin = o.origin ?? `http://127.0.0.1:${port}`;
    return fetch(base + path, { method: "POST", headers: h, body: (o.body ?? "{}") as BodyInit });
  };
  const spec = JSON.stringify({ type: "image/png", size: 10, partSize: 10 });
  const begin = async (session = "live", jwt = alice()) => {
    const r = await call(`/api/sessions/${session}/attachments/uploads`, { jwt, body: spec });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as { id?: string } };
  };
  // 持ち主が送り切って upload を片付ける（同じ利用者の同時 3 本の上限に当たらないように）
  const finish = async (id: string | undefined, jwt = alice()) => {
    const r = await call(`/api/sessions/live/attachments/uploads/${id}/parts/0`, { jwt, body: PNG10, type: "application/octet-stream" });
    assert.equal(r.status, 200);
  };

  before(async () => {
    center = createHttpServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ path: "/saved/x.png", bytes: 10, type: "image/png" }));
      });
    });
    await new Promise<void>((r) => center.listen(0, "127.0.0.1", r));
    jwks = await startJwks([key]);
    dir = mkdtempSync(join(pkg, ".auth-test-"));
    const settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: `http://127.0.0.1:${(center.address() as AddressInfo).port}`, token: "t-0123456789" } }), { mode: 0o600 });
    execFileSync(process.execPath, [nuxtBin(), "build"], { cwd: pkg, stdio: "pipe" });
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    child = spawn("node", [".output/server/index.mjs"], {
      cwd: pkg,
      stdio: "pipe",
      env: { PATH: process.env.PATH ?? "", CF_TEAM: TEAM, CF_AUD: AUD, ALLOWED_EMAILS: "alice@example.test,bob@example.test", PROXY_KEY, WEB_CF_CERTS_URL: jwks.url, WEB_SETTINGS_FILE: settings, HOST: "127.0.0.1", PORT: String(port) },
    });
    child.stdout?.on("data", () => {});
    child.stderr?.on("data", () => {});
    for (let i = 0; ; i++) {
      try {
        await fetch(`${base}/api/me`);
        break;
      } catch {
        if (i > 100) throw new Error("server が起動しない");
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });
  after(async () => {
    child?.kill("SIGTERM");
    await jwks?.close();
    center?.closeAllConnections();
    center?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("基準: 正しい JWT・Origin では開始できる", async () => {
    const r = await begin();
    assert.equal(r.status, 200);
    assert.ok(r.json.id);
    await finish(r.json.id);
  });

  const START = "/api/sessions/live/attachments/uploads";
  it("開始: JWT 無し・別の署名・許可外の利用者・共有鍵無し・別の Origin・Origin 無しは全部断る", async () => {
    const cases: [string, Promise<Response>][] = [
      ["JWT 無し", call(START, { jwt: null, body: spec })],
      ["壊れた JWT", call(START, { jwt: "a.b.c", body: spec })],
      ["許可外の利用者", call(START, { jwt: outsider(), body: spec })],
      ["共有鍵無し", call(START, { proxy: false, body: spec })],
      ["別の Origin", call(START, { origin: "https://evil.example", body: spec })],
      ["Origin 無し", call(START, { origin: null, body: spec })],
    ];
    for (const [label, p] of cases) {
      const s = (await p).status;
      assert.ok(s === 401 || s === 403, `${label}: ${s}`);
    }
  });

  it("部分の送信: JWT 無し・別の Origin・許可外の利用者は断る（正しい id でも）", async () => {
    const { status, json } = await begin();
    assert.equal(status, 200);
    assert.ok(json.id);
    const part = `/api/sessions/live/attachments/uploads/${json.id}/parts/0`;
    const bytes = PNG10;
    for (const [label, o] of [["JWT 無し", { jwt: null }], ["別の Origin", { origin: "https://evil.example" }], ["許可外", { jwt: outsider() }]] as const) {
      const r = await call(part, { ...o, body: bytes, type: "application/octet-stream" });
      assert.ok(r.status === 401 || r.status === 403, `${label}: ${r.status}`);
    }
    await finish(json.id);
  });

  it("別の利用者（許可された別の email）の id では部分を送れない（404）", async () => {
    const { status, json } = await begin("live", alice());
    assert.equal(status, 200);
    assert.ok(json.id);
    const r = await call(`/api/sessions/live/attachments/uploads/${json.id}/parts/0`, { jwt: bob(), body: PNG10, type: "application/octet-stream" });
    assert.equal(r.status, 404);
    await finish(json.id);
  });

  it("別の session の口では部分を送れない（404）", async () => {
    const { status, json } = await begin("live", alice());
    assert.equal(status, 200);
    assert.ok(json.id);
    const r = await call(`/api/sessions/other/attachments/uploads/${json.id}/parts/0`, { body: PNG10, type: "application/octet-stream" });
    assert.equal(r.status, 404);
    await finish(json.id);
  });

  it("断られた後も、持ち主は同じ id で送り切れる（他人の試しで壊れない）", async () => {
    const { status, json } = await begin("live", alice());
    assert.equal(status, 200);
    assert.ok(json.id);
    const part = `/api/sessions/live/attachments/uploads/${json.id}/parts/0`;
    await call(part, { jwt: bob(), body: PNG10, type: "application/octet-stream" });
    const r = await call(part, { body: PNG10, type: "application/octet-stream" });
    assert.equal(r.status, 200, await r.text());
  });
});
