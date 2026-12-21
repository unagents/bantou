import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { DistributionError, ReadCredential, type HttpRequest, evaluateCandidate, hostTarget, listVersions, selectNewerStable } from "../../src/distribution/index.ts";
import { LIST_URL, TARGET, dist, sha, world } from "./v2-fixture.ts";

const ROOT = join(import.meta.dirname, ".tmp-discover-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));

const SRC = { type: "versions-list", url: LIST_URL } as const;
const spec = (version: string, bytes = dist(version)) => ({ version, bytes });
const code = (c: string) => (e: unknown) => e instanceof DistributionError && e.code === c;

describe("listVersions", () => {
  test("stable only, newest first; prerelease and non-matching pluginId / target skipped", async () => {
    const w = world([spec("1.0.0"), spec("1.10.0"), spec("1.2.0"), spec("2.0.0-rc.1"), { ...spec("3.0.0"), ids: ["other"] }]);
    const r = await listVersions(SRC, { ...w, pluginId: "alpha" });
    assert.deepEqual(r.versions, ["1.10.0", "1.2.0", "1.0.0"]);
    assert.deepEqual(r.skipped.map((s) => s.reason).sort(), ["does not include alpha", "prerelease"]);
    const t = await listVersions(SRC, { ...w, requireTarget: "darwin-arm64" });
    assert.deepEqual(t.versions, []);
  });
  test("an invalid list is a metadata error", async () => {
    await assert.rejects(listVersions(SRC, world([], { listBody: { schemaVersion: 2, versions: [] } })), code("metadata-invalid"));
  });
  test("a non https / credentialed source is refused", async () => {
    for (const url of ["http://dist.example.com/v.json", "https://u:p@dist.example.com/v.json"]) {
      await assert.rejects(listVersions({ type: "versions-list", url }, world([])), code("source-invalid"));
    }
  });
});

describe("evaluateCandidate", () => {
  test("returns one draft per pluginId, sharing the archive artifact", async () => {
    const b = dist("1.1.0");
    const ds = await evaluateCandidate(SRC, "1.1.0", world([spec("1.1.0", b)]));
    assert.deepEqual(ds.map((d) => d.pluginId), ["alpha", "beta"]);
    for (const d of ds) {
      assert.equal(d.pluginVersion, "1.1.0");
      assert.deepEqual(d.artifacts, [{ target: TARGET, archive: "archives/demo-1.1.0.tar.gz", sha256: sha(b) }]);
      assert.equal(d.manifest.pluginId, d.pluginId);
    }
    const one = await evaluateCandidate(SRC, "1.1.0", { ...world([spec("1.1.0", b)]), pluginId: "beta" });
    assert.deepEqual(one.map((d) => d.pluginId), ["beta"]);
  });
  test("an https ref on another host is fetched without our credential", async () => {
    const b = dist("1.1.0");
    const calls: HttpRequest[] = [];
    const w = world([{ ...spec("1.1.0", b), ref: "https://cdn.example.com/a/demo.tar.gz" }], { calls });
    const ds = await evaluateCandidate(SRC, "1.1.0", { ...w, credentials: async (h) => (h === "dist.example.com" ? new ReadCredential("tok-123456789") : undefined) });
    assert.equal(ds[0]!.artifacts[0]!.archive, "https://cdn.example.com/a/demo.tar.gz");
    assert.equal(calls.find((c) => c.url === LIST_URL)!.headers.authorization, "Bearer tok-123456789");
    assert.equal(calls.find((c) => c.url.startsWith("https://cdn."))!.headers.authorization, undefined);
  });
  test("rejects bad index, manifest/index mismatch, missing entrypoint, incompatible contract, version mismatch, SHA mismatch", async () => {
    const cases: [string, Buffer][] = [
      ["empty index", dist("1.1.0", ["alpha", "beta"], { index: { schemaVersion: 1, plugins: [] } })],
      ["no index", dist("1.1.0", ["alpha", "beta"], { noIndex: true })],
      ["index lacks beta", dist("1.1.0", ["alpha"])],
      ["pluginId mismatch", dist("1.1.0", ["alpha", "beta"], { manifestOver: { beta: { pluginId: "zzz" } } })],
      ["entrypoint missing", dist("1.1.0", ["alpha", "beta"], { manifestOver: { beta: { entrypoint: { path: "nope.js", kind: "esm" } } } })],
      ["contract major", dist("1.1.0", ["alpha", "beta"], { manifestOver: { beta: { contractVersion: "2.0.0" } } })],
      ["version mismatch", dist("1.0.9")],
      ["target not in manifest", dist("1.1.0", ["alpha", "beta"], { manifestOver: { beta: { targets: ["darwin-arm64"] } } })],
    ];
    for (const [name, b] of cases) {
      await assert.rejects(evaluateCandidate(SRC, "1.1.0", world([spec("1.1.0", b)])), code("manifest-invalid"), name);
    }
    await assert.rejects(evaluateCandidate(SRC, "1.1.0", world([{ ...spec("1.1.0"), sha256: "0".repeat(64) }])), code("sha256-mismatch"));
  });
  test("rejects http / credentialed / escaping refs", async () => {
    for (const ref of ["http://dist.example.com/a.tar.gz", "https://u:p@dist.example.com/a.tar.gz", "../../a.tar.gz", "/abs.tar.gz"]) {
      const listBody = { schemaVersion: 1, versions: [{ version: "1.1.0", pluginIds: ["alpha"], archives: [{ target: TARGET, ref, sha256: "a".repeat(64) }] }] };
      await assert.rejects(evaluateCandidate(SRC, "1.1.0", world([], { listBody })), code("metadata-invalid"), ref);
    }
  });
  test("a prerelease or unlisted version is refused", async () => {
    const w = world([spec("1.1.0"), spec("1.2.0-rc.1")]);
    await assert.rejects(evaluateCandidate(SRC, "1.2.0-rc.1", w), /prerelease/);
    await assert.rejects(evaluateCandidate(SRC, "9.9.9", w), /not in the versions list/);
  });
  test("never executes pack code and writes nothing", async () => {
    const marker = join(ROOT, "executed");
    const b = dist("1.1.0", ["alpha", "beta"], { extra: [
      { name: "package/package.json", data: JSON.stringify({ scripts: { postinstall: `touch ${marker}`, install: `touch ${marker}` } }) },
      { name: "package/evil.js", data: `require("node:fs").writeFileSync(${JSON.stringify(marker)},"x")` },
    ] });
    await evaluateCandidate(SRC, "1.1.0", world([spec("1.1.0", b)]));
    assert.ok(!existsSync(marker));
  });
});

describe("SemVer comparison beyond 2^53", () => {
  test("listVersions orders and selectNewerStable separates versions Number cannot tell apart", async () => {
    const big = "9007199254740993.0.0", big2 = "9007199254740992.0.0";
    const w = world([spec(big, dist(big)), spec(big2, dist(big2))]);
    assert.deepEqual((await listVersions(SRC, w)).versions, [big, big2]);
    const r = await selectNewerStable(SRC, big2, w);
    assert.ok(r.status === "found" && r.version === big);
  });
});

describe("selectNewerStable", () => {
  test("picks the newest stable version above current, skipping prerelease", async () => {
    const r = await selectNewerStable(SRC, "1.0.0", world([spec("1.0.0"), spec("1.1.0"), spec("1.2.0"), spec("1.3.0-rc.1")]));
    assert.ok(r.status === "found");
    assert.equal(r.version, "1.2.0");
    assert.deepEqual(r.drafts.map((d) => d.pluginId), ["alpha", "beta"]);
  });
  test("up-to-date when nothing newer", async () => {
    const r = await selectNewerStable(SRC, "1.2.0", world([spec("1.2.0"), spec("1.3.0-rc.1")]));
    assert.equal(r.status, "up-to-date");
  });
  test("skips SHA mismatch, invalid index and contract-major mismatch, then tries the next", async () => {
    const w = world([
      spec("1.0.0"),
      spec("1.1.0"),
      spec("1.2.0", dist("1.2.0", ["alpha", "beta"], { manifestOver: { alpha: { contractVersion: "2.0.0" } } })),
      spec("1.3.0", dist("1.3.0", ["alpha", "beta"], { noIndex: true })),
      { ...spec("1.4.0"), sha256: "0".repeat(64) },
    ]);
    const r = await selectNewerStable(SRC, "1.0.0", w);
    assert.ok(r.status === "found");
    assert.equal(r.version, "1.1.0");
    assert.deepEqual(r.rejected.map((x) => x.version), ["1.4.0", "1.3.0", "1.2.0"]);
    assert.deepEqual(r.rejected.map((x) => x.code), ["sha256-mismatch", "manifest-invalid", "manifest-invalid"]);
  });
  test("all candidates fail: keep current with each reason", async () => {
    const r = await selectNewerStable(SRC, "1.0.0", world([spec("1.0.0"), spec("1.1.0", dist("1.1.0", ["alpha", "beta"], { noIndex: true }))]));
    assert.equal(r.status, "keep-current");
    if (r.status === "keep-current") assert.equal(r.rejected.length, 1);
  });
  test("unreachable list keeps current", async () => {
    const http = async () => { throw new Error("ECONNREFUSED"); };
    const r = await selectNewerStable(SRC, "1.0.0", { http, credentials: async () => undefined });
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


