import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import type { CatalogPlugin } from "../../src/contract/index.ts";
import {
  DistributionError, type Http, defaultHttp, scrub, type HttpRequest, PACK_MANIFEST_FILE, ReadCredential, fetchAndExpand, fileReadConfig, noCredentials, parseTgz,
} from "../../src/distribution/index.ts";

const ROOT = join(import.meta.dirname, ".tmp-distribution-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(ROOT, `d${++n}`);

const TOKEN = "ghp_TESTONLYabcdefghijklmnopqrstuvwxyz0123456789";
const TARGET = "linux-x64-gnu";

// ---- tar builder ----
type E = { name: string; data?: string | Buffer; type?: string; link?: string; mode?: number };
function header(e: E, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(e.name, 0, 100, "utf8");
  h.write((e.mode ?? 0o644).toString(8).padStart(7, "0") + "\0", 100);
  h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.fill(" ", 148, 156);
  h.write(e.type ?? "0", 156);
  if (e.link) h.write(e.link, 157, 100);
  h.write("ustar\0", 257); h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function tar(entries: E[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const d = Buffer.from(e.data ?? "");
    parts.push(header(e, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
const tgz = (entries: E[]) => gzipSync(tar(entries));

const manifest = (over: Record<string, unknown> = {}) => ({
  manifestVersion: 1, pluginId: "demo", version: "1.2.3", contractVersion: "1.0.0", targets: [TARGET],
  runtimes: [{ name: "node", range: ">=22" }], entrypoint: { path: "dist/index.js", kind: "node-module" },
  capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
  models: { models: [{ id: "m1", label: "M1" }], defaultModelId: "m1" },
  settings: { schemaVersion: 1, fields: [] }, ...over,
});
const goodEntries = (m: object = manifest()): E[] => [
  { name: `package/${PACK_MANIFEST_FILE}`, data: JSON.stringify(m) },
  { name: "package/dist/index.js", data: "export {}\n" },
  { name: "package/node_modules/dep/index.js", data: "x" },
];

const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const sri = (b: Buffer) => `sha512-${createHash("sha512").update(b).digest("base64")}`;

function plugin(source: CatalogPlugin["source"], artifactId: string, bytes: Buffer, over: Partial<CatalogPlugin> = {}): CatalogPlugin {
  return {
    pluginId: "demo", enabled: true, source, pluginVersion: "1.2.3", contractVersion: "1.0.0",
    artifacts: [{ target: TARGET, artifactId, sha256: sha(bytes) }],
    execution: { modes: ["worker"], startupTimeoutMs: 1000, settings: { schemaVersion: 1, values: {} } } as never, ...over,
  };
}

type Fake = { http: Http; calls: HttpRequest[] };
function fake(routes: Record<string, { status?: number; json?: unknown; body?: Buffer; location?: string }>): Fake {
  const calls: HttpRequest[] = [];
  const http: Http = async (req) => {
    calls.push(req);
    const r = routes[req.url];
    if (!r) return { status: 404, headers: {}, body: new Uint8Array() };
    const headers: Record<string, string> = r.location ? { location: r.location } : {};
    return { status: r.status ?? 200, headers, body: r.json !== undefined ? Buffer.from(JSON.stringify(r.json)) : (r.body ?? new Uint8Array()) };
  };
  return { http, calls };
}

const NPM_SRC = { type: "npm", registry: "npmjs", package: "@bantou/demo" } as const;
function npmWorld(bytes: Buffer, over: { tarballHost?: string; integrity?: string; version?: string } = {}) {
  const file = "bantou-demo-1.2.3.tgz";
  const host = over.tarballHost ?? "registry.npmjs.org";
  const turl = `https://${host}/@bantou/demo/-/${file}`;
  return fake({
    "https://registry.npmjs.org/@bantou%2fdemo": { json: { versions: { [over.version ?? "1.2.3"]: { name: "@bantou/demo", version: "1.2.3", dist: { tarball: turl, integrity: over.integrity ?? sri(bytes) } } } } },
    [turl]: { body: bytes },
  });
}
const credsFor = (host: string) => async (h: string) => (h === host ? new ReadCredential(TOKEN) : undefined);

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

describe("fetchAndExpand: npm", () => {
  test("accepts a valid pack and sends the credential only to the registry host", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b);
    const dest = fresh();
    const r = await fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, dest, { http: w.http, credentials: credsFor("registry.npmjs.org") });
    assert.equal(r.manifest.pluginId, "demo");
    assert.equal(r.sha256, sha(b));
    assert.deepEqual(r.files, [PACK_MANIFEST_FILE, "dist/index.js", "node_modules/dep/index.js"]);
    assert.equal(readFileSync(join(dest, "dist/index.js"), "utf8"), "export {}\n");
    assert.equal(w.calls.length, 2);
    assert.ok(w.calls.every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  });
  test("works without credentials (no authorization header)", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b);
    await fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials });
    assert.ok(w.calls.every((c) => c.headers.authorization === undefined));
  });
  test("rejects a SHA-256 mismatch and leaves nothing", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b);
    const p = plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b);
    p.artifacts[0]!.sha256 = "0".repeat(64);
    const dest = fresh();
    await rejects(fetchAndExpand(p, TARGET, dest, { http: w.http, credentials: noCredentials }), "sha256-mismatch", dest);
  });
  test("rejects registry integrity mismatch", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b, { integrity: sri(Buffer.from("other")) });
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials }), "integrity-mismatch");
  });
  test("rejects a version not published (no fallback to another version)", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b, { version: "1.2.4" });
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials }), "version-mismatch");
  });
  test("rejects a manifest version different from the catalog version", async () => {
    const b = tgz(goodEntries(manifest({ version: "1.2.4" })));
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: npmWorld(b).http, credentials: noCredentials }), "manifest-invalid");
  });
  test("rejects a target the pack does not support / a target without artifact", async () => {
    const b = tgz(goodEntries(manifest({ targets: ["darwin-arm64"] })));
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: npmWorld(b).http, credentials: noCredentials }), "manifest-invalid");
    const b2 = tgz(goodEntries());
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b2), "darwin-arm64", fresh(), { http: npmWorld(b2).http, credentials: noCredentials }), "no-artifact");
  });
  test("rejects wrong pluginId, invalid manifest, missing manifest, missing entrypoint", async () => {
    const run = async (entries: E[], code: string) => {
      const b = tgz(entries);
      await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: npmWorld(b).http, credentials: noCredentials }), code);
    };
    await run(goodEntries(manifest({ pluginId: "other" })), "manifest-invalid");
    await run(goodEntries(manifest({ entrypoint: { path: "../x.js", kind: "node-module" } })), "manifest-invalid");
    await run(goodEntries(manifest({ unknownField: 1 })), "manifest-invalid");
    await run([{ name: "package/dist/index.js", data: "x" }], "manifest-invalid");
    await run(goodEntries(manifest({ entrypoint: { path: "dist/missing.js", kind: "node-module" } })), "manifest-invalid");
  });
  test("rejects a tarball URL on another host (arbitrary URL) without contacting it", async () => {
    const b = tgz(goodEntries());
    const w = npmWorld(b, { tarballHost: "evil.example.com" });
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: credsFor("registry.npmjs.org") }), "url-not-allowed");
    assert.ok(w.calls.every((c) => new URL(c.url).host === "registry.npmjs.org"));
  });
  test("does not fall back when the registry fails; credential stays out of the error", async () => {
    const b = tgz(goodEntries());
    const w = fake({});
    const e = await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: credsFor("registry.npmjs.org") }), "http-error");
    assert.equal(w.calls.length, 1);
    assert.ok(!e.stack?.includes(TOKEN));
  });
  test("scrubs the credential from errors thrown by the transport", async () => {
    const http: Http = async (req) => { throw new Error(`boom ${req.headers.authorization} ${TOKEN}`); };
    const b = tgz(goodEntries());
    const e = await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http, credentials: credsFor("registry.npmjs.org") }), "http-error");
    assert.ok(!e.message.includes("Bearer " + TOKEN));
  });
  test("rejects a disabled plugin", async () => {
    const b = tgz(goodEntries());
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b, { enabled: false }), TARGET, fresh(), { http: npmWorld(b).http, credentials: noCredentials }), "disabled");
  });
  test("gitea packages use the declared host", async () => {
    const b = tgz(goodEntries());
    const turl = "https://git.example.com/api/packages/bantou/npm/@bantou/demo/-/bantou-demo-1.2.3.tgz";
    const w = fake({
      "https://git.example.com/api/packages/bantou/npm/@bantou%2fdemo": { json: { versions: { "1.2.3": { name: "@bantou/demo", version: "1.2.3", dist: { tarball: turl, integrity: sri(b) } } } } },
      [turl]: { body: b },
    });
    const src = { type: "npm", registry: "gitea-packages", host: "git.example.com", package: "@bantou/demo" } as const;
    await fetchAndExpand(plugin(src, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials });
  });
});

describe("fetchAndExpand: release", () => {
  const SRC = { type: "release", provider: "github", repo: "bantou/demo-dist", tagPrefix: "v" } as const;
  const rel = (b: Buffer, over: object = {}) => ({
    tag_name: "v1.2.3", draft: false,
    assets: [{ name: "demo-linux-x64-gnu.tgz", url: "https://api.github.com/repos/bantou/demo-dist/releases/assets/5" }], ...over,
  });
  const relUrl = "https://api.github.com/repos/bantou/demo-dist/releases/tags/v1.2.3";
  test("accepts, following a redirect to a download host without the credential", async () => {
    const b = tgz(goodEntries());
    const w = fake({
      [relUrl]: { json: rel(b) },
      "https://api.github.com/repos/bantou/demo-dist/releases/assets/5": { status: 302, location: "https://objects.githubusercontent.com/x" },
      "https://objects.githubusercontent.com/x": { body: b },
    });
    const r = await fetchAndExpand(plugin(SRC, "demo-linux-x64-gnu.tgz", b), TARGET, fresh(), { http: w.http, credentials: credsFor("api.github.com") });
    assert.equal(r.manifest.version, "1.2.3");
    assert.equal(w.calls.at(-1)!.headers.authorization, undefined);
    assert.equal(w.calls[0]!.headers.authorization, `Bearer ${TOKEN}`);
  });
  test("rejects a redirect to an unrelated host, a draft, and a missing asset", async () => {
    const b = tgz(goodEntries());
    const w = fake({ [relUrl]: { json: rel(b) }, "https://api.github.com/repos/bantou/demo-dist/releases/assets/5": { status: 302, location: "https://evil.example.com/x" } });
    await rejects(fetchAndExpand(plugin(SRC, "demo-linux-x64-gnu.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials }), "url-not-allowed");
    await rejects(fetchAndExpand(plugin(SRC, "demo-linux-x64-gnu.tgz", b), TARGET, fresh(), { http: fake({ [relUrl]: { json: rel(b, { draft: true }) } }).http, credentials: noCredentials }), "version-mismatch");
    await rejects(fetchAndExpand(plugin(SRC, "demo-other.tgz", b), TARGET, fresh(), { http: fake({ [relUrl]: { json: rel(b) } }).http, credentials: noCredentials }), "no-artifact");
  });
  test("an asset URL on another host is refused; only the tagged release API is used (no branch/source archive)", async () => {
    const b = tgz(goodEntries());
    const w = fake({ [relUrl]: { json: rel(b, { assets: [{ name: "demo-linux-x64-gnu.tgz", url: "https://evil.example.com/a" }] }) } });
    await rejects(fetchAndExpand(plugin(SRC, "demo-linux-x64-gnu.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials }), "url-not-allowed");
    assert.deepEqual(w.calls.map((c) => c.url), [relUrl]);
  });
  test("gitea release uses browser_download_url on the declared host", async () => {
    const b = tgz(goodEntries());
    const src = { type: "release", provider: "gitea", host: "git.example.com", repo: "bantou/demo-dist", tagPrefix: "" } as const;
    const w = fake({
      "https://git.example.com/api/v1/repos/bantou/demo-dist/releases/tags/1.2.3": { json: { tag_name: "1.2.3", draft: false, assets: [{ name: "a.tgz", browser_download_url: "https://git.example.com/bantou/demo-dist/releases/download/1.2.3/a.tgz" }] } },
      "https://git.example.com/bantou/demo-dist/releases/download/1.2.3/a.tgz": { body: b },
    });
    await fetchAndExpand(plugin(src, "a.tgz", b), TARGET, fresh(), { http: w.http, credentials: noCredentials });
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
    const b = tgz([...goodEntries(), { name: "package/../escape.js", data: "x" }]);
    const dest = fresh();
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, dest, { http: npmWorld(b).http, credentials: noCredentials }), "archive-invalid", dest);
    assert.ok(!existsSync(join(ROOT, "escape.js")));
  });
  test("lifecycle scripts in package.json are never run", async () => {
    const marker = join(ROOT, "ran");
    const b = tgz([...goodEntries(), { name: "package/package.json", data: JSON.stringify({ scripts: { postinstall: `touch ${marker}`, install: `touch ${marker}` } }) }]);
    await fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http: npmWorld(b).http, credentials: noCredentials });
    assert.ok(!existsSync(marker));
  });
});

describe("read config", () => {
  test("reads the host entry; redacts on print; rejects loose permissions", async () => {
    const f = join(ROOT, "read.json");
    writeFileSync(f, JSON.stringify({ version: 1, hosts: { "registry.npmjs.org": { token: TOKEN } } }), { mode: 0o600 });
    const p = fileReadConfig(f);
    const c = await p("registry.npmjs.org");
    assert.ok(c);
    assert.ok(!String(c).includes(TOKEN) && !JSON.stringify(c).includes(TOKEN));
    assert.equal(await p("other.example.com"), undefined);
    assert.equal(await fileReadConfig(join(ROOT, "nope.json"))("x"), undefined);
    chmodSync(f, 0o644);
    await assert.rejects(p("registry.npmjs.org"), (e: unknown) => e instanceof DistributionError && !e.message.includes(TOKEN));
  });
});

describe("review fixes (EP-A2b)", () => {
  const badT = (entries: E[], re: RegExp) => assert.throws(() => parseTgz(tgz(entries)), (e: unknown) => e instanceof DistributionError && e.code === "archive-invalid" && re.test(e.message));
  const run = (b: Buffer, dest: string) => fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, dest, { http: npmWorld(b).http, credentials: noCredentials });

  test("1. an existing destDir is never removed, even when it is non-empty", async () => {
    const dest = fresh();
    mkdirSync(dest);
    writeFileSync(join(dest, "keep.txt"), "precious");
    await assert.rejects(run(tgz(goodEntries()), dest), (e: unknown) => e instanceof DistributionError && e.code === "archive-invalid");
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
    const b = tgz(goodEntries());
    await rejects(fetchAndExpand(plugin(NPM_SRC, "bantou-demo-1.2.3.tgz", b), TARGET, fresh(), { http, credentials: noCredentials, maxDownloadBytes: 1000 }), "too-large");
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
  test("9. github-packages tarball may redirect to githubusercontent without the credential", async () => {
    const b = tgz(goodEntries());
    const file = "bantou-demo-1.2.3.tgz";
    const turl = `https://npm.pkg.github.com/download/@bantou/demo/1.2.3/${file}`;
    const cdn = `https://pkg-containers.githubusercontent.com/x/${file}`;
    const w = fake({
      "https://npm.pkg.github.com/@bantou%2fdemo": { json: { versions: { "1.2.3": { name: "@bantou/demo", version: "1.2.3", dist: { tarball: turl, integrity: sri(b) } } } } },
      [turl]: { status: 302, location: cdn },
      [cdn]: { body: b },
    });
    const src = { type: "npm", registry: "github-packages", package: "@bantou/demo" } as const;
    await fetchAndExpand(plugin(src, file, b), TARGET, fresh(), { http: w.http, credentials: credsFor("npm.pkg.github.com") });
    const last = w.calls.at(-1)!;
    assert.equal(last.url, cdn);
    assert.equal(last.headers.authorization, undefined);
    // other hosts stay refused
    const w2 = fake({
      "https://npm.pkg.github.com/@bantou%2fdemo": { json: { versions: { "1.2.3": { name: "@bantou/demo", version: "1.2.3", dist: { tarball: turl, integrity: sri(b) } } } } },
      [turl]: { status: 302, location: "https://evil.example.com/x.tgz" },
    });
    await rejects(fetchAndExpand(plugin(src, file, b), TARGET, fresh(), { http: w2.http, credentials: noCredentials }), "url-not-allowed");
  });
});
