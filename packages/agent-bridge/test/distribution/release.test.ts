import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import { type Http, evaluateCandidate, releaseAssetPlan, listVersions, noCredentials, selectNewerStable } from "../../src/distribution/index.ts";

const ROOT = join(import.meta.dirname, ".tmp-release-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));

const TARGETS = ["linux-x64-gnu", "darwin-arm64"];
const GH = { type: "release", provider: "github", repo: "o/demo", tagPrefix: "v" } as const;
const GT = { type: "release", provider: "gitea", host: "gitea.example.com", repo: "o/demo", tagPrefix: "" } as const;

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


const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

type Rel = { tag: string; draft?: boolean; prerelease?: boolean; assets: Record<string, Buffer> };
/** 偽の GitHub / Gitea の releases API。ソースアーカイブの URL（zipball・tarball）は呼ばれたら記録する。 */
function api(kind: "github" | "gitea", rels: Rel[], log: string[] = [], pageSize = 100): Http {
  const host = kind === "github" ? "api.github.com" : "gitea.example.com";
  const pre = kind === "github" ? "/repos/o/demo" : "/api/v1/repos/o/demo";
  const dl = (r: Rel, n: string) => (kind === "github" ? `https://api.github.com/repos/o/demo/releases/assets/${r.tag}/${n}` : `https://gitea.example.com/o/demo/releases/download/${r.tag}/${n}`);
  const view = (r: Rel) => ({
    tag_name: r.tag, draft: !!r.draft, prerelease: !!r.prerelease, zipball_url: `https://${host}${pre}/zipball/${r.tag}`, tarball_url: `https://${host}${pre}/tarball/${r.tag}`,
    assets: Object.keys(r.assets).map((n) => ({ name: n, url: dl(r, n), browser_download_url: dl(r, n) })),
  });
  const ok = (j: unknown) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(j)) });
  return async (req) => {
    const u = new URL(req.url);
    log.push(u.host + u.pathname + u.search);
    if (u.host !== host) return { status: 404, headers: {}, body: new Uint8Array() };
    if (/\/(zipball|tarball)\//.test(u.pathname)) return { status: 200, headers: {}, body: Buffer.from("source") };
    if (u.pathname === `${pre}/releases`) {
      const page = Number(u.searchParams.get("page") ?? "1");
      return ok(rels.slice((page - 1) * pageSize, page * pageSize).map(view));
    }
    const t = /\/releases\/tags\/(.+)$/.exec(u.pathname);
    if (t) { const r = rels.find((x) => x.tag === decodeURIComponent(t[1]!)); return r ? ok(view(r)) : { status: 404, headers: {}, body: new Uint8Array() }; }
    for (const r of rels) for (const [n, b] of Object.entries(r.assets)) if (req.url === dl(r, n)) return { status: 200, headers: {}, body: b };
    return { status: 404, headers: {}, body: new Uint8Array() };
  };
}
const opts = (http: Http) => ({ http, credentials: noCredentials, tmpRoot: ROOT, pluginId: "demo" });
const leftovers = () => readdirSync(ROOT).filter((n) => n.startsWith("bantou-discover-"));
const rel = (v: string, extra: Partial<Rel> = {}, tag = `v${v}`): Rel => ({ tag, assets: { [`demo-${v}.tgz`]: pack(v) }, ...extra });

for (const [name, kind, src, tagOf] of [["GitHub", "github", GH, (v: string) => `v${v}`], ["Gitea", "gitea", GT, (v: string) => v]] as const) {
  describe(`release ${name}`, () => {
    const R = (v: string, extra: Partial<Rel> = {}) => rel(v, { ...extra }, tagOf(v));
    test("listVersions: stable newest first; draft, prerelease, foreign tags, bad names skipped", async () => {
      const rels = [
        R("1.0.0"), R("1.10.0"), R("1.2.0"), R("2.0.0", { draft: true }), R("2.1.0", { prerelease: true }), R("2.2.0-rc.1"),
        { tag: "nightly", assets: {} }, { tag: tagOf("1.5.0"), assets: { "other-1.5.0.tgz": pack("1.5.0") } },
        { tag: tagOf("1.6.0"), assets: { "demo-1.6.0.zip": Buffer.from("x") } },
      ];
      const l = await listVersions(src, opts(api(kind, rels)));
      assert.deepEqual(l.versions, ["1.10.0", "1.2.0", "1.0.0"]);
      const reasons = Object.fromEntries(l.skipped.map((x) => [x.version, x.reason]));
      assert.equal(reasons["2.0.0"], "draft");
      assert.equal(reasons["2.1.0"], "prerelease");
      assert.equal(reasons["2.2.0-rc.1"], "prerelease");
      assert.match(reasons["1.5.0"]!, /no versioned pack/);
    });
    test("listVersions follows pages and stops at the page limit", async () => {
      const rels = ["1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.4.0"].map((v) => R(v));
      const all = await listVersions(src, { ...opts(api(kind, rels, [], 2)), maxPages: 10 });
      assert.equal(all.versions.length, 5);
      const log: string[] = [];
      const lim = await listVersions(src, { ...opts(api(kind, rels, log, 2)), maxPages: 2 });
      assert.deepEqual(lim.versions, ["1.3.0", "1.2.0", "1.1.0", "1.0.0"].filter((v) => lim.versions.includes(v)));
      assert.equal(lim.versions.length, 4);
      assert.equal(log.length, 2);
    });
    test("single all-target pack: every target shares the artifactId and sha256", async () => {
      const r = R("1.1.0");
      const d = await evaluateCandidate(src, "1.1.0", { ...opts(api(kind, [r])), requireTarget: "darwin-arm64" });
      assert.deepEqual(d.artifacts.map((a) => a.target), TARGETS);
      for (const a of d.artifacts) { assert.equal(a.artifactId, "demo-1.1.0.tgz"); assert.equal(a.sha256, sha(r.assets["demo-1.1.0.tgz"]!)); }
      assert.deepEqual(leftovers(), []);
    });
    test("per-target packs are preferred over the all-target pack; each gets its own artifactId and sha256", async () => {
      const lin = pack("1.1.0", { targets: ["linux-x64-gnu"] }), mac = pack("1.1.0", { targets: ["darwin-arm64"] });
      const r = R("1.1.0", { assets: { "demo-1.1.0.tgz": pack("1.1.0"), "demo-1.1.0-linux-x64-gnu.tgz": lin, "demo-1.1.0-darwin-arm64.tgz": mac } });
      const d = await evaluateCandidate(src, "1.1.0", opts(api(kind, [r])));
      assert.deepEqual(d.artifacts, [ // target 名の順（asset の順に依らない）
        { target: "darwin-arm64", artifactId: "demo-1.1.0-darwin-arm64.tgz", sha256: sha(mac) },
        { target: "linux-x64-gnu", artifactId: "demo-1.1.0-linux-x64-gnu.tgz", sha256: sha(lin) },
      ]);
      await assert.rejects(evaluateCandidate(src, "1.1.0", { ...opts(api(kind, [r])), requireTarget: "win32-x64" }), /no pack for target/);
      assert.deepEqual(leftovers(), []);
    });
    test("per-target packs whose manifests disagree (version / contractVersion / own target) are rejected", async () => {
      const lin = pack("1.1.0", { targets: ["linux-x64-gnu"] });
      for (const [bad, re] of [[pack("1.1.0", { targets: ["darwin-arm64"], contractVersion: "1.1.0" }), /differs from the other packs/], [pack("1.1.0", { targets: ["linux-x64-gnu"] }), /does not list its target/], [pack("1.2.0", { targets: ["darwin-arm64"] }), /manifest version/]] as const) {
        const r = R("1.1.0", { assets: { "demo-1.1.0-linux-x64-gnu.tgz": lin, "demo-1.1.0-darwin-arm64.tgz": bad } });
        await assert.rejects(evaluateCandidate(src, "1.1.0", opts(api(kind, [r]))), re);
      }
      assert.deepEqual(leftovers(), []);
    });
    test("draft, prerelease and wrongly named assets are not used; source archives are never requested", async () => {
      const log: string[] = [];
      const rels = [R("1.1.0", { draft: true }), R("1.2.0", { prerelease: true }), R("1.3.0", { assets: { "demo-1.3.0.zip": pack("1.3.0"), "demo.tgz": pack("1.3.0"), "other-1.3.0.tgz": pack("1.3.0") } })];
      for (const v of ["1.1.0", "1.2.0"]) await assert.rejects(evaluateCandidate(src, v, opts(api(kind, rels, log))), /draft|prerelease/);
      await assert.rejects(evaluateCandidate(src, "1.3.0", opts(api(kind, rels, log))), (e: { code?: string }) => e.code === "no-artifact");
      await assert.rejects(evaluateCandidate(src, "1.3.0", { ...opts(api(kind, rels, log)), pluginId: undefined }), /pluginId is required/);
      assert.ok(!log.some((l) => /zipball|tarball/.test(l)));
    });
    test("per-target packs must agree on every target-independent manifest part", async () => {
      const lin = pack("1.1.0", { targets: ["linux-x64-gnu"] });
      for (const over of [{ models: { models: [{ id: "m2", label: "M2" }], defaultModelId: "m2" } }, { capabilities: { interactive: false, worker: true, resume: false, interrupt: false, approval: false, usage: false } }]) {
        const r = R("1.1.0", { assets: { "demo-1.1.0-linux-x64-gnu.tgz": lin, "demo-1.1.0-darwin-arm64.tgz": pack("1.1.0", { targets: ["darwin-arm64"], ...over }) } });
        await assert.rejects(evaluateCandidate(src, "1.1.0", opts(api(kind, [r]))), /differs from the other packs/);
      }
    });
    test("per-target draft does not depend on the asset order", async () => {
      const lin = pack("1.1.0", { targets: ["linux-x64-gnu"] }), mac = pack("1.1.0", { targets: ["darwin-arm64"] });
      const a = R("1.1.0", { assets: { "demo-1.1.0-linux-x64-gnu.tgz": lin, "demo-1.1.0-darwin-arm64.tgz": mac } });
      const b = R("1.1.0", { assets: { "demo-1.1.0-darwin-arm64.tgz": mac, "demo-1.1.0-linux-x64-gnu.tgz": lin } });
      assert.deepEqual(await evaluateCandidate(src, "1.1.0", opts(api(kind, [a]))), await evaluateCandidate(src, "1.1.0", opts(api(kind, [b]))));
    });
    test("page limit cut-off is recorded in skipped", async () => {
      const rels = ["1.0.0", "1.1.0", "1.2.0"].map((v) => R(v));
      const lim = await listVersions(src, { ...opts(api(kind, rels, [], 1)), maxPages: 2 });
      assert.ok(lim.skipped.some((x) => x.version === "*" && /打ち切った/.test(x.reason)));
      const all = await listVersions(src, { ...opts(api(kind, rels, [], 1)), maxPages: 10 });
      assert.ok(!all.skipped.some((x) => /打ち切った/.test(x.reason)));
    });
    test("selectNewerStable: picks the newest valid one, skipping failing versions", async () => {
      const rels = [
        R("1.0.0"), R("1.1.0"), R("1.2.0", { assets: { "demo-1.2.0.tgz": pack("1.2.0", { contractVersion: "2.0.0" }) } }),
        R("1.3.0", { assets: { "demo-1.3.0.tgz": pack("1.3.0", { pluginId: "evil" }) } }), R("1.4.0", { draft: true }), R("1.5.0", { prerelease: true }),
      ];
      const log: string[] = [];
      const r = await selectNewerStable(src, "1.0.0", opts(api(kind, rels, log)));
      assert.equal(r.status, "found");
      if (r.status === "found") { assert.equal(r.version, "1.1.0"); assert.deepEqual(r.rejected.map((x) => [x.version, x.code]), [["1.3.0", "manifest-invalid"], ["1.2.0", "manifest-invalid"]]); }
      assert.ok(!log.some((l) => /zipball|tarball/.test(l)));
      assert.deepEqual(leftovers(), []);
    });
    test("selectNewerStable: nothing newer / all fail / API down", async () => {
      assert.equal((await selectNewerStable(src, "1.0.0", opts(api(kind, [R("1.0.0"), R("2.0.0", { draft: true })])))).status, "up-to-date");
      const bad = [R("1.1.0", { assets: { "demo-1.1.0.tgz": pack("1.1.0", { targets: [] }) } })];
      assert.equal((await selectNewerStable(src, "1.0.0", opts(api(kind, bad)))).status, "keep-current");
      const down: Http = async () => { throw new Error("offline"); };
      const r = await selectNewerStable(src, "1.0.0", opts(down));
      assert.equal(r.status, "keep-current");
    });
  });
}

test("releaseAssetPlan: only a valid target id counts as a per-target asset", () => {
  assert.deepEqual(releaseAssetPlan("demo", "1.1.0", ["demo-1.1.0-rc1.tgz", "demo-1.1.0.tgz"]), { kind: "single", name: "demo-1.1.0.tgz" });
  assert.equal(releaseAssetPlan("demo", "1.1.0", ["demo-1.1.0-rc1.tgz"]), null);
  assert.deepEqual(releaseAssetPlan("demo", "1.1.0", ["demo-1.1.0-linux-x64-gnu.tgz", "demo-1.1.0-linux-x64.tgz"]), { kind: "per-target", assets: [{ name: "demo-1.1.0-linux-x64-gnu.tgz", target: "linux-x64-gnu" }] });
});
