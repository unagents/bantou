import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import { type Http, DistributionError, evaluateCandidate, hostTarget, listVersions, noCredentials, selectNewerStable } from "../../src/distribution/index.ts";

const ROOT = join(import.meta.dirname, ".tmp-discover-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));

const TARGETS = ["linux-x64-gnu", "darwin-arm64"];
const SRC = { type: "npm", registry: "npmjs", package: "@bantou/demo" } as const;

function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.fill(" ", 148, 156);
  h.write("0", 156);
  h.write("ustar\0", 257); h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function tgz(entries: { name: string; data: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const d = Buffer.from(e.data);
    parts.push(header(e.name, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}
const manifest = (version: string, over: Record<string, unknown> = {}) => ({
  manifestVersion: 1, pluginId: "demo", version, contractVersion: "1.0.0", targets: TARGETS,
  runtimes: [{ name: "node", range: ">=22" }], entrypoint: { path: "dist/index.js", kind: "node-module" },
  capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
  models: { models: [{ id: "m1", label: "M1" }], defaultModelId: "m1" },
  settings: { schemaVersion: 1, fields: [] }, ...over,
});
const pack = (version: string, over: Record<string, unknown> = {}) =>
  tgz([{ name: "package/bantou-plugin.json", data: JSON.stringify(manifest(version, over)) }, { name: "package/dist/index.js", data: "export {}\n" }]);

type V = { bytes: Buffer; deprecated?: string; badIntegrity?: boolean };
function registry(vs: Record<string, V>): Http {
  const versions: Record<string, unknown> = {};
  for (const [v, x] of Object.entries(vs)) {
    versions[v] = {
      name: "@bantou/demo", version: v, ...(x.deprecated ? { deprecated: x.deprecated } : {}),
      dist: { tarball: `https://registry.npmjs.org/@bantou/demo/-/bantou-demo-${v}.tgz`, integrity: `sha512-${createHash("sha512").update(x.badIntegrity ? "other" : x.bytes).digest("base64")}` },
    };
  }
  return async (req) => {
    const u = new URL(req.url);
    if (u.pathname === "/@bantou%2fdemo") return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ versions })) };
    const m = /bantou-demo-(.+)\.tgz$/.exec(u.pathname);
    if (m && vs[m[1]!]) return { status: 200, headers: {}, body: vs[m[1]!]!.bytes };
    return { status: 404, headers: {}, body: new Uint8Array() };
  };
}
const opts = (http: Http) => ({ http, credentials: noCredentials, tmpRoot: ROOT });
const leftovers = () => readdirSync(ROOT).filter((n) => n.startsWith("bantou-discover-"));

describe("listVersions", () => {
  test("stable only, newest first; prerelease and deprecated skipped", async () => {
    const http = registry({
      "1.0.0": { bytes: pack("1.0.0") }, "1.10.0": { bytes: pack("1.10.0") }, "1.2.0": { bytes: pack("1.2.0") },
      "2.0.0-beta.1": { bytes: pack("2.0.0-beta.1") }, "1.9.0": { bytes: pack("1.9.0"), deprecated: "use 1.10" },
    });
    const l = await listVersions(SRC, opts(http));
    assert.deepEqual(l.versions, ["1.10.0", "1.2.0", "1.0.0"]);
    assert.deepEqual(l.skipped.map((s) => [s.version, s.reason]).sort(), [["1.9.0", "deprecated"], ["2.0.0-beta.1", "prerelease"]]);
  });
});

describe("evaluateCandidate", () => {
  test("returns a draft with every manifest target sharing the tarball id and sha256", async () => {
    const b = pack("1.1.0");
    const d = await evaluateCandidate(SRC, "1.1.0", { ...opts(registry({ "1.1.0": { bytes: b } })), pluginId: "demo", requireTarget: "darwin-arm64" });
    assert.equal(d.pluginVersion, "1.1.0");
    assert.equal(d.contractVersion, "1.0.0");
    assert.deepEqual(d.artifacts.map((a) => a.target), TARGETS);
    for (const a of d.artifacts) { assert.equal(a.artifactId, "bantou-demo-1.1.0.tgz"); assert.equal(a.sha256, createHash("sha256").update(b).digest("hex")); }
    assert.equal(d.models.defaultModelId, "m1");
    assert.equal(d.settings.schemaVersion, 1);
    assert.deepEqual(leftovers(), []);
  });
  test("rejects missing required target / wrong pluginId / missing entrypoint, leaving no temp dir", async () => {
    const http = registry({ "1.1.0": { bytes: pack("1.1.0") }, "1.2.0": { bytes: pack("1.2.0", { entrypoint: { path: "dist/none.js", kind: "node-module" } }) } });
    await assert.rejects(evaluateCandidate(SRC, "1.1.0", { ...opts(http), requireTarget: "win32-x64" }), /does not support target/);
    await assert.rejects(evaluateCandidate(SRC, "1.1.0", { ...opts(http), pluginId: "other" }), /pluginId/);
    await assert.rejects(evaluateCandidate(SRC, "1.2.0", opts(http)), /entrypoint/);
    assert.deepEqual(leftovers(), []);
  });
});

describe("SemVer comparison beyond 2^53", () => {
  test("listVersions orders and selectNewerStable separates versions Number cannot tell apart", async () => {
    const a = "1.0.9007199254740992", b = "1.0.9007199254740993";
    const http = registry({ [a]: { bytes: pack(a) }, [b]: { bytes: pack(b) } });
    assert.deepEqual((await listVersions(SRC, opts(http))).versions, [b, a]);
    const r = await selectNewerStable(SRC, a, opts(http));
    assert.equal(r.status, "found");
    if (r.status === "found") assert.equal(r.version, b);
    assert.equal((await selectNewerStable(SRC, b, opts(http))).status, "up-to-date");
  });
});

describe("tmpRoot is required", () => {
  test("evaluateCandidate without tmpRoot is a source-invalid error", async () => {
    const http = registry({ "1.1.0": { bytes: pack("1.1.0") } });
    await assert.rejects(evaluateCandidate(SRC, "1.1.0", { http, credentials: noCredentials } as never), (e: { code?: string }) => e.code === "source-invalid");
  });
});

describe("selectNewerStable", () => {
  test("picks the newest stable version above current, skipping prerelease", async () => {
    const http = registry({ "1.0.0": { bytes: pack("1.0.0") }, "1.1.0": { bytes: pack("1.1.0") }, "1.2.0": { bytes: pack("1.2.0") }, "1.3.0-rc.1": { bytes: pack("1.3.0-rc.1") } });
    const r = await selectNewerStable(SRC, "1.0.0", opts(http));
    assert.equal(r.status, "found");
    if (r.status === "found") { assert.equal(r.version, "1.2.0"); assert.deepEqual(r.rejected, []); }
    assert.deepEqual(leftovers(), []);
  });
  test("up-to-date when nothing newer", async () => {
    const r = await selectNewerStable(SRC, "1.2.0", opts(registry({ "1.2.0": { bytes: pack("1.2.0") }, "1.3.0-rc.1": { bytes: pack("1.3.0-rc.1") } })));
    assert.equal(r.status, "up-to-date");
  });
  test("skips contract-major mismatch, invalid manifest and integrity mismatch, then tries the next", async () => {
    const http = registry({
      "1.0.0": { bytes: pack("1.0.0") },
      "1.1.0": { bytes: pack("1.1.0") },
      "1.2.0": { bytes: pack("1.2.0", { contractVersion: "2.0.0" }) },
      "1.3.0": { bytes: pack("1.3.0", { targets: [] }) },
      "1.4.0": { bytes: pack("1.4.0"), badIntegrity: true },
    });
    const r = await selectNewerStable(SRC, "1.0.0", opts(http));
    assert.equal(r.status, "found");
    if (r.status === "found") {
      assert.equal(r.version, "1.1.0");
      assert.deepEqual(r.rejected.map((x) => [x.version, x.code]), [["1.4.0", "integrity-mismatch"], ["1.3.0", "manifest-invalid"], ["1.2.0", "manifest-invalid"]]);
      assert.match(r.rejected[2]!.reason, /contractVersion/);
    }
    assert.deepEqual(leftovers(), []);
  });
  test("SHA-256 mismatch between registry bytes and integrity is rejected", async () => {
    const r = await selectNewerStable(SRC, "1.0.0", opts(registry({ "1.1.0": { bytes: pack("1.1.0"), badIntegrity: true } })));
    assert.equal(r.status, "keep-current");
  });
  test("all candidates fail: keep current with each reason", async () => {
    const http = registry({ "1.1.0": { bytes: pack("1.1.0", { contractVersion: "3.0.0" }) }, "1.2.0": { bytes: pack("1.2.0", { pluginId: "BAD" }) } });
    const r = await selectNewerStable(SRC, "1.0.0", opts(http));
    assert.equal(r.status, "keep-current");
    if (r.status === "keep-current") { assert.deepEqual(r.rejected.map((x) => x.version), ["1.2.0", "1.1.0"]); assert.ok(r.rejected.every((x) => x.reason.length > 0)); }
    assert.deepEqual(leftovers(), []);
  });
  test("unreachable registry keeps current", async () => {
    const http: Http = async () => { throw new Error("offline"); };
    const r = await selectNewerStable(SRC, "1.0.0", opts(http));
    assert.equal(r.status, "keep-current");
    if (r.status === "keep-current") assert.equal(r.rejected[0]!.version, "*");
  });
});

describe("hostTarget", () => {
  const report = (h: Record<string, unknown>) => ({ getReport: () => ({ header: h }) });
  const none = () => [] as string[];
  test("non-linux has no libc suffix", () => {
    assert.equal(hostTarget({ platform: "darwin", arch: "arm64" }), "darwin-arm64");
    assert.equal(hostTarget({ platform: "win32", arch: "x64" }), "win32-x64");
  });
  test("glibcVersionRuntime means gnu", () => {
    assert.equal(hostTarget({ platform: "linux", arch: "x64", report: report({ glibcVersionRuntime: "2.35" }), listDir: none }), "linux-x64-gnu");
  });
  test("report without glibc and ld-musl present means musl", () => {
    const listDir = (d: string) => (d === "/lib" ? ["ld-musl-x86_64.so.1"] : []);
    assert.equal(hostTarget({ platform: "linux", arch: "x64", report: report({}), listDir }), "linux-x64-musl");
  });
  test("no process.report: ld-musl means musl, ld-linux means gnu", () => {
    assert.equal(hostTarget({ platform: "linux", arch: "arm64", report: undefined, listDir: (d) => (d === "/lib" ? ["ld-musl-aarch64.so.1"] : []) }), "linux-arm64-musl");
    assert.equal(hostTarget({ platform: "linux", arch: "x64", report: undefined, listDir: (d) => (d === "/lib64" ? ["ld-linux-x86-64.so.2"] : []) }), "linux-x64-gnu");
  });
  test("cannot decide: error, not a musl guess", () => {
    assert.throws(() => hostTarget({ platform: "linux", arch: "x64", report: undefined, listDir: none }), /cannot determine the libc/);
  });
  test("non-linux with an unknown arch is an error", () => {
    assert.throws(() => hostTarget({ platform: "darwin", arch: "x64-rc1" }), (e: { code?: string }) => e.code === "source-invalid");
    assert.throws(() => hostTarget({ platform: "win32", arch: "x64-rc1" }), (e: { code?: string }) => e.code === "source-invalid");
  });
  test("real host returns a valid id", () => { assert.match(hostTarget(), /^[a-z0-9]+-[a-z0-9]+(-(gnu|musl))?$/); });
});

test("temp root stays clean", () => { assert.ok(existsSync(ROOT)); assert.deepEqual(leftovers(), []); });
