import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { AUD, PROXY_KEY, goodClaims, makeKey, sign, startJwks, TEAM } from "./utils/guard/helpers";
import { getTransport } from "../../app/tauri/transport";

// 本物の bantou-web（build 済み）の手前に、relay を真似た短い中継を置く（body 256KiB 超は切る・chunked は断る・応答は 30 秒まで）。
// 偽の center が受けた画像の sha256 が、元と同じで 1 回だけである事を確かめる。transport は app の本物を使う。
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

const RELAY_MAX = 256 * 1024;
const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const make = (mb: number, head: Buffer) => Buffer.concat([head, randomBytes(Math.round(mb * 1024 * 1024) - head.length)]);

describe("分割 upload が relay（256KiB・chunked 不可）を通る", () => {
  let jwks: Awaited<ReturnType<typeof startJwks>>;
  let child: ChildProcess;
  let center: Server;
  let relay: Server;
  let relayBase = "";
  let dir = "";
  const got: { url: string; sha: string; type: string | undefined }[] = [];
  let relayCut = 0;
  const g = globalThis as unknown as Record<string, unknown>;
  const savedFetch = g.fetch;

  before(async () => {
    const key = makeKey("relay-kid");
    jwks = await startJwks([key]);
    center = createHttpServer((req, res) => {
      const cs: Buffer[] = [];
      req.on("data", (c: Buffer) => cs.push(c));
      req.on("end", () => {
        const body = Buffer.concat(cs);
        got.push({ url: req.url ?? "", sha: sha(body), type: req.headers["content-type"] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ path: `/saved/${sha(body).slice(0, 8)}.png`, bytes: body.length, type: req.headers["content-type"] }));
      });
    });
    await new Promise<void>((r) => center.listen(0, "127.0.0.1", r));
    dir = mkdtempSync(join(tmpdir(), "bantou-web-relay-"));
    const settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: `http://127.0.0.1:${(center.address() as AddressInfo).port}/mcp`, token: "t-0123456789" } }), { mode: 0o600 });
    execFileSync(process.execPath, [nuxtBin(), "build"], { cwd: pkg, stdio: "pipe" });
    const port = await freePort();
    child = spawn("node", [".output/server/index.mjs"], {
      cwd: pkg,
      stdio: "pipe",
      env: { PATH: process.env.PATH ?? "", CF_TEAM: TEAM, CF_AUD: AUD, ALLOWED_EMAILS: "alice@example.test", PROXY_KEY, WEB_CF_CERTS_URL: jwks.url, WEB_SETTINGS_FILE: settings, HOST: "127.0.0.1", PORT: String(port) },
    });
    child.stdout?.on("data", () => {});
    child.stderr?.on("data", () => {});
    for (let i = 0; ; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/api/me`);
        break;
      } catch {
        if (i > 100) throw new Error("server が起動しない");
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // relay: Cloudflare が足す header もここで付ける
    relay = createHttpServer((req, res) => {
      const len = Number(req.headers["content-length"]);
      if (req.headers["transfer-encoding"] || !Number.isFinite(len)) {
        res.writeHead(411).end();
        return;
      }
      if (len > RELAY_MAX) {
        relayCut++;
        req.destroy();
        res.destroy();
        return;
      }
      const up = httpRequest({ host: "127.0.0.1", port, path: req.url, method: req.method, headers: { ...req.headers, "x-bantou-proxy-key": PROXY_KEY, "cf-access-jwt-assertion": sign(key, goodClaims()), origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` } }, (ur) => {
        res.writeHead(ur.statusCode ?? 502, ur.headers);
        ur.pipe(res);
      });
      up.setTimeout(30_000, () => {
        up.destroy();
        res.writeHead(504).end();
      });
      up.on("error", () => res.writeHead(502).end());
      req.pipe(up);
    });
    await new Promise<void>((r) => relay.listen(0, "127.0.0.1", r));
    relayBase = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
    g.fetch = (url: string, init?: RequestInit) => (savedFetch as typeof fetch)(url.startsWith("/") ? relayBase + url : url, init);
    g.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.location = { reload() {} };
  });
  after(async () => {
    g.fetch = savedFetch;
    child?.kill("SIGTERM");
    await jwks?.close();
    relay?.closeAllConnections();
    relay?.close();
    center?.closeAllConnections();
    center?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const attach = (bytes: Uint8Array) => getTransport().invoke<{ saved: string[]; attached?: unknown[] }>("session_attach_bytes", undefined, { headers: { "x-bantou-session": "live" }, body: bytes });

  for (const [mb, head, label] of [[0.1, PNG_HEAD, "PNG"], [0.25, JPG_HEAD, "JPEG"], [1, PNG_HEAD, "PNG"], [3, JPG_HEAD, "JPEG"], [8, PNG_HEAD, "PNG"], [19, JPG_HEAD, "JPEG"]] as const) {
    it(`${mb}MB ${label}: 同じ中身（sha256）で center へ 1 回だけ届く`, async () => {
      const b = make(mb, head);
      const n = got.length;
      const r = await attach(b);
      assert.equal(r.saved.length, 1);
      assert.equal(got.length - n, 1);
      assert.equal(got[n]!.sha, sha(b));
      assert.equal(got[n]!.url, "/sessions/live/attachments");
    });
  }

  it("直す前の形（1 回で 0.3MB 以上を送る）は relay で落ちる", async () => {
    const cut = relayCut;
    const b = make(0.3, PNG_HEAD);
    await assert.rejects(savedFetch === undefined ? Promise.reject(new Error("x")) : (savedFetch as typeof fetch)(`${relayBase}/api/sessions/live/attachments`, { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array(b) }));
    assert.equal(relayCut, cut + 1);
  });

  it("20MB 超は始める前に断る（部分は送らない）", async () => {
    const n = got.length;
    await assert.rejects(attach(make(20.5, PNG_HEAD)), /20MB/);
    assert.equal(got.length, n);
  });

  it("途中の部分が 502 でも 2 回までやり直し、同じ中身で 1 回だけ届く", async () => {
    const orig = g.fetch as typeof fetch;
    let failed = 0;
    g.fetch = (url: string, init?: RequestInit) => {
      if (/\/parts\/[12]$/.test(url) && failed < 2) {
        failed++;
        return Promise.resolve(new Response("<html>Bad Gateway</html>", { status: 502 }));
      }
      return orig(url, init);
    };
    try {
      const b = make(1, PNG_HEAD);
      const n = got.length;
      await attach(b);
      assert.equal(failed, 2);
      assert.equal(got.length - n, 1);
      assert.equal(got[n]!.sha, sha(b));
    } finally {
      g.fetch = orig;
    }
  });
});
