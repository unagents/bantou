import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { after, describe, test } from "node:test";
import {
  DistributionError, type Http, type HttpRequest, type HttpResponse, defaultHttp, scrub, ReadCredential, fetchAndExpand, fileReadConfig, noCredentials, parseTgz, resolveArchiveUrl,
} from "../../src/distribution/index.ts";
import { type E, LIST_URL, TARGET, dist, manifest, sha, tar, tgz, world } from "./v2-fixture.ts";

const ROOT = join(import.meta.dirname, ".tmp-distribution-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(ROOT, `d${++n}`);

const TOKEN = "ghp_TESTONLYabcdefghijklmnopqrstuvwxyz0123456789";
const HOST = "dist.example.com";
const credsFor = (host: string) => async (h: string) => (h === host ? new ReadCredential(TOKEN) : undefined);
const distEntries = (): E[] => [
  { name: "package/bantou-distribution.json", data: JSON.stringify({ schemaVersion: 1, plugins: [{ pluginId: "alpha", manifest: "alpha/bantou-plugin.json" }, { pluginId: "beta", manifest: "beta/bantou-plugin.json" }] }) },
  { name: "package/alpha/bantou-plugin.json", data: JSON.stringify(manifest("alpha", "1.2.3")) },
  { name: "package/alpha/index.js", data: "export {}\n" },
  { name: "package/beta/bantou-plugin.json", data: JSON.stringify(manifest("beta", "1.2.3")) },
  { name: "package/beta/index.js", data: "export {}\n" },
  { name: "package/node_modules/dep/index.js", data: "x" },
];
const REF = "archives/demo-1.2.3.tar.gz";
/** 偽の HTTPS に b を置き、版一覧 URL から取って dest へ展開する。 */
const expandOne = (b: Buffer, dest: string, o: { sha256?: string; ref?: string; credentials?: typeof noCredentials; calls?: HttpRequest[] } = {}) => {
  const w = world([{ version: "1.2.3", bytes: b, ref: o.ref ?? REF }], { calls: o.calls });
  return fetchAndExpand(LIST_URL, o.ref ?? REF, o.sha256 ?? sha(b), dest, { ...w, credentials: o.credentials ?? w.credentials });
};

async function rejects(p: Promise<unknown>, code: string, dest?: string): Promise<DistributionError> {
  try { await p; } catch (e) {
    assert.ok(e instanceof DistributionError, String(e));
    assert.equal(e.code, code, e.message);
    assert.ok(!e.message.includes(TOKEN));
    if (dest) assert.ok(!existsSync(dest), "dest must not be left behind");
    return e;
  }
  throw new Error("expected rejection");
}

describe("fetchAndExpand: versions-list archive", () => {
  test("accepts, expands, sends the credential only to the host of each URL", async () => {
    const b = tgz(distEntries());
    const dest = fresh(), calls: HttpRequest[] = [];
    const r = await expandOne(b, dest, { credentials: credsFor(HOST), calls });
    assert.deepEqual(r.plugins.map((p) => p.pluginId), ["alpha", "beta"]);
    assert.equal(r.sha256, sha(b));
    assert.deepEqual(r.files, ["alpha/bantou-plugin.json", "alpha/index.js", "bantou-distribution.json", "beta/bantou-plugin.json", "beta/index.js", "node_modules/dep/index.js"]);
    assert.equal(readFileSync(join(dest, "alpha/index.js"), "utf8"), "export {}\n");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://dist.example.com/demo/archives/demo-1.2.3.tar.gz");
    assert.equal(calls[0]!.headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  });
  test("relative and https refs resolve; http, credentials and escaping refs are refused without a request", async () => {
    assert.equal(resolveArchiveUrl(LIST_URL, "a/b.tar.gz"), "https://dist.example.com/demo/a/b.tar.gz");
    assert.equal(resolveArchiveUrl(LIST_URL, "https://cdn.example.com/x.tar.gz"), "https://cdn.example.com/x.tar.gz");
    for (const ref of ["http://dist.example.com/x.tar.gz", "https://u:p@dist.example.com/x.tar.gz", "ftp://x/y"]) {
      assert.throws(() => resolveArchiveUrl(LIST_URL, ref), (e: unknown) => e instanceof DistributionError && e.code === "url-not-allowed", ref);
    }
    const b = tgz(distEntries());
    const dest = fresh();
    await rejects(expandOne(b, dest, { ref: "https://u:p@dist.example.com/x.tar.gz" }), "url-not-allowed", dest);
  });
  test("works without credentials (no authorization header)", async () => {
    const calls: HttpRequest[] = [];
    await expandOne(tgz(distEntries()), fresh(), { calls });
    assert.ok(calls.every((c) => c.headers.authorization === undefined));
  });
  test("rejects a SHA-256 mismatch and leaves nothing", async () => {
    const dest = fresh();
    await rejects(expandOne(tgz(distEntries()), dest, { sha256: "0".repeat(64) }), "sha256-mismatch", dest);
  });
  test("rejects a bad index / manifest and leaves nothing", async () => {
    const mk = (over: Partial<Record<string, string>>): Buffer => tgz(distEntries().map((e) => ({ ...e, data: over[e.name] ?? e.data })));
    const cases: [string, Buffer][] = [
      ["index not json", mk({ "package/bantou-distribution.json": "{" })],
      ["index missing manifest", mk({ "package/bantou-distribution.json": JSON.stringify({ schemaVersion: 1, plugins: [{ pluginId: "alpha", manifest: "nope.json" }] }) })],
      ["pluginId differs", mk({ "package/beta/bantou-plugin.json": JSON.stringify(manifest("gamma", "1.2.3")) })],
      ["manifest invalid", mk({ "package/beta/bantou-plugin.json": "{}" })],
      ["entrypoint missing", mk({ "package/beta/bantou-plugin.json": JSON.stringify(manifest("beta", "1.2.3", { entrypoint: { path: "x.js", kind: "esm" } })) })],
      ["index escapes", mk({ "package/bantou-distribution.json": JSON.stringify({ schemaVersion: 1, plugins: [{ pluginId: "alpha", manifest: "../alpha/bantou-plugin.json" }] }) })],
    ];
    for (const [name, b] of cases) {
      const dest = fresh();
      await rejects(expandOne(b, dest), "manifest-invalid", dest).catch((e) => { throw new Error(`${name}: ${e.message}`); });
    }
    const dest = fresh();
    await rejects(expandOne(tgz(distEntries().filter((e) => !e.name.endsWith("distribution.json"))), dest), "manifest-invalid", dest);
  });
  test("a redirect to another host is refused; the credential stays out of the error", async () => {
    const b = tgz(distEntries());
    const http: Http = async (req): Promise<HttpResponse> => (req.url.endsWith(".tar.gz") ? { status: 302, headers: { location: "https://evil.example.com/x" }, body: new Uint8Array() } : { status: 404, headers: {}, body: new Uint8Array() });
    await rejects(fetchAndExpand(LIST_URL, REF, sha(b), fresh(), { http, credentials: credsFor(HOST) }), "url-not-allowed");
  });
  test("a same-host redirect is followed", async () => {
    const b = tgz(distEntries());
    const http: Http = async (req): Promise<HttpResponse> => req.url.endsWith("/demo/archives/demo-1.2.3.tar.gz")
      ? { status: 302, headers: { location: "/demo/real.tar.gz" }, body: new Uint8Array() }
      : req.url.endsWith("/demo/real.tar.gz") ? { status: 200, headers: {}, body: b } : { status: 404, headers: {}, body: new Uint8Array() };
    const r = await fetchAndExpand(LIST_URL, REF, sha(b), fresh(), { http, credentials: noCredentials });
    assert.equal(r.sha256, sha(b));
  });
  test("scrubs the credential from errors thrown by the transport", async () => {
    const http: Http = async () => { throw new Error(`boom Bearer ${TOKEN} ${TOKEN}`); };
    const e = await rejects(fetchAndExpand(LIST_URL, REF, "a".repeat(64), fresh(), { http, credentials: credsFor(HOST) }), "http-error");
    assert.ok(!e.message.includes(TOKEN));
  });
  test("an existing destDir is never removed", async () => {
    const dest = fresh();
    mkdirSync(dest);
    writeFileSync(join(dest, "keep"), "x");
    await rejects(expandOne(tgz(distEntries()), dest), "archive-invalid");
    assert.equal(readFileSync(join(dest, "keep"), "utf8"), "x");
  });
});

describe("archive safety", () => {
  const bad = (entries: E[], re = /./) => assert.throws(() => parseTgz(tgz(entries)), (e: unknown) => e instanceof DistributionError && e.code === "archive-invalid" && re.test(e.message));
  test("path escape and absolute paths", () => {
    bad([{ name: "package/../evil.js", data: "x" }], /unsafe path/);
    bad([{ name: "/etc/passwd", data: "x" }], /unsafe path/);
    bad([{ name: "package/a/../../b", data: "x" }], /unsafe path/);
    bad([{ name: "package/a\\b", data: "x" }], /unsafe path/);
  });
  test("symlink, hardlink, device, fifo, pax entries", () => {
    bad([{ name: "package/l", type: "2", link: "/etc/passwd" }], /not allowed/);
    bad([{ name: "package/h", type: "1", link: "package/x" }], /not allowed/);
    bad([{ name: "package/d", type: "3" }], /not allowed/);
    bad([{ name: "package/f", type: "6" }], /not allowed/);
    bad([{ name: "package/x", type: "x", data: "path=../../e" }], /not allowed/);
  });
  test("duplicates, conflicts, credential files", () => {
    bad([{ name: "package/a", data: "1" }, { name: "package/a", data: "2" }], /duplicate/);
    bad([{ name: "package/a", data: "1" }, { name: "package/a/b", data: "2" }], /conflict/);
    bad([{ name: "package/.npmrc", data: "//x:_authToken=y" }], /not allowed/);
  });
  test("corrupt: bad gzip, bad checksum, truncated, empty, size limit", () => {
    assert.throws(() => parseTgz(Buffer.from("not gzip")), /archive-invalid/);
    const t = tar([{ name: "package/a", data: "x" }]);
    t[10] ^= 0xff;
    assert.throws(() => parseTgz(gzipSync(t)), /checksum|malformed/);
    assert.throws(() => parseTgz(gzipSync(tar([{ name: "package/a", data: "x".repeat(2000) }]).subarray(0, 700))), /archive-invalid/);
    assert.throws(() => parseTgz(gzipSync(Buffer.alloc(1024))), /empty/);
    assert.throws(() => parseTgz(tgz([{ name: "package/a", data: "x".repeat(5000) }]), { maxUnpackedBytes: 1000, maxEntries: 10 }), /limit/);
  });
  test("an unsafe archive writes nothing", async () => {
    const b = tgz([...distEntries(), { name: "package/../escape.js", data: "x" }]);
    const dest = fresh();
    await rejects(expandOne(b, dest), "archive-invalid", dest);
    assert.ok(!existsSync(join(ROOT, "escape.js")));
  });
  test("lifecycle scripts in package.json are never run", async () => {
    const marker = join(ROOT, "ran");
    const b = tgz([...distEntries(), { name: "package/package.json", data: JSON.stringify({ scripts: { postinstall: `touch ${marker}`, install: `touch ${marker}` } }) }]);
    await expandOne(b, fresh());
    assert.ok(!existsSync(marker));
  });
});

describe("read config", () => {
  test("reads the host entry; redacts on print; rejects loose permissions", async () => {
    const f = join(ROOT, "read.json");
    writeFileSync(f, JSON.stringify({ version: 1, hosts: { "dist.example.com": { token: TOKEN } } }), { mode: 0o600 });
    const p = fileReadConfig(f);
    const c = await p("dist.example.com");
    assert.ok(c);
    assert.ok(!String(c).includes(TOKEN) && !JSON.stringify(c).includes(TOKEN));
    assert.equal(await p("other.example.com"), undefined);
    assert.equal(await fileReadConfig(join(ROOT, "nope.json"))("x"), undefined);
    chmodSync(f, 0o644);
    await assert.rejects(p("dist.example.com"), (e: unknown) => e instanceof DistributionError && !e.message.includes(TOKEN));
  });
});

describe("review fixes (EP-A2b)", () => {
  const badT = (entries: E[], re: RegExp) => assert.throws(() => parseTgz(tgz(entries)), (e: unknown) => e instanceof DistributionError && e.code === "archive-invalid" && re.test(e.message));
  const run = (b: Buffer, dest: string) => expandOne(b, dest);

  test("1. an existing destDir is never removed, even when it is non-empty", async () => {
    const dest = fresh();
    mkdirSync(dest);
    writeFileSync(join(dest, "keep.txt"), "precious");
    await assert.rejects(run(tgz(distEntries()), dest), (e: unknown) => e instanceof DistributionError && e.code === "archive-invalid");
    assert.equal(readFileSync(join(dest, "keep.txt"), "utf8"), "precious");
  });
  test("2. case-only and Unicode-normalization duplicates are rejected", () => {
    badT([{ name: "package/A.js", data: "1" }, { name: "package/a.js", data: "2" }], /duplicate/);
    badT([{ name: "package/\u00e9.js", data: "1" }, { name: "package/e\u0301.js", data: "2" }], /duplicate/);
    badT([{ name: "package/A", data: "1" }, { name: "package/a/b", data: "2" }], /conflict/);
  });
  test("4. many entries conflict check stays fast", () => {
    const es: E[] = [];
    for (let i = 0; i < 20000; i++) es.push({ name: `package/d/f${i}.js`, data: "x" });
    const t0 = Date.now();
    parseTgz(tgz(es));
    assert.ok(Date.now() - t0 < 3000);
  });
  test("5. a mix of package/ and non-package/ entries is rejected", () => {
    badT([{ name: "package/a", data: "1" }, { name: "b", data: "2" }], /package\//);
    badT([{ name: "b", data: "2" }, { name: "package/a", data: "1" }], /package\//);
  });
  test("6. NUL inside a name is rejected", () => {
    badT([{ name: "package/a\0b.js", data: "1" }], /NUL/);
  });
  test("7. read config: symlink is refused", async () => {
    const real = join(ROOT, "real-read.json");
    writeFileSync(real, JSON.stringify({ version: 1, hosts: { h: { token: TOKEN } } }), { mode: 0o600 });
    const link = join(ROOT, "link-read.json");
    symlinkSync(real, link);
    await assert.rejects(fileReadConfig(link)("h"), (e: unknown) => e instanceof DistributionError && e.code === "credentials-invalid" && !e.message.includes(TOKEN));
  });
  test("8. short secrets and their base64 form are scrubbed", () => {
    assert.equal(scrub("tok abc end", ["abc"]), "tok [redacted] end");
    const b64 = Buffer.from("user:pw").toString("base64");
    assert.ok(!scrub(`x ${b64} y`, ["user:pw"]).includes(b64));
  });
  test("3. an oversized content-length is refused before the body is used", async () => {
    const http: Http = async () => ({ status: 200, headers: { "content-length": "999999" }, body: new Uint8Array(10) });
    const b = tgz(distEntries());
    await rejects(fetchAndExpand(LIST_URL, "a.tgz", sha(b), fresh(), { http, credentials: noCredentials, maxDownloadBytes: 1000 }), "too-large");
  });
  test("3. defaultHttp aborts a streamed body at the limit", async () => {
    const { createServer } = await import("node:http");
    let sent = 0;
    const srv = createServer((_q, res) => {
      res.writeHead(200, { "transfer-encoding": "chunked" });
      const t = setInterval(() => { sent += 1000; if (!res.write(Buffer.alloc(1000))) return; }, 1);
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      await assert.rejects(defaultHttp({ url: `http://127.0.0.1:${port}/`, headers: {}, maxBytes: 5000 }), (e: unknown) => e instanceof DistributionError && e.code === "too-large");
    } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
  });
});
