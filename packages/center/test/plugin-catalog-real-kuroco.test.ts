// 本物の Kuroco（@kuroco/runtime）に対する test。隔離 HTTPS（127.0.0.1 の ephemeral port・自己署名）に版一覧と合成パックを置く。
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Target } from "@kuroco/contract";
import { createCenterKurocoPort, type KurocoPort } from "../src/kuroco-port.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";
import { startPluginUpdater } from "../src/plugin-catalog-update.ts";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-real-kuroco-"));
const NUL = String.fromCharCode(0);
const target: Target = { os: process.platform, cpu: process.arch, runtime: (globalThis as { Bun?: unknown }).Bun ? "bun" : "node" } as Target;
const otherTarget: Target = { os: process.platform === "darwin" ? "linux" : "darwin", cpu: process.arch, runtime: target.runtime } as Target;

function tarOf(entries: { path: string; data: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const h = Buffer.alloc(512);
    h.write(e.path, 0, 100, "utf8");
    h.write(`0000644${NUL}0000000${NUL}0000000${NUL}`, 100);
    h.write(data.length.toString(8).padStart(11, "0") + NUL, 124);
    h.write(`00000000000${NUL}`, 136);
    h.fill(" ", 148, 156);
    h.write("0", 156);
    h.write(`ustar${NUL}00`, 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}${NUL} `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
type PackOpt = { models?: unknown[]; modes?: string[]; targets?: Target[] };
const pluginManifest = (id: string, version: string, o: PackOpt) => ({
  schemaVersion: 1, pluginId: id, version, contractVersion: 1, entrypoint: `plugins/${id}/index.mjs`,
  capabilities: { modes: (o.modes ?? ["interactive", "worker"]).map((m) => ({ id: m, send: true })), resume: false },
  targets: o.targets ?? [target],
  models: o.models ?? [{ id: "m-small", displayName: "Small" }, { id: "m-large", displayName: "Large", default: true }],
  settings: { effort: { type: "string", default: "mid" } },
});
// 2 つの pluginId（alpha・beta）を 1 つのアーカイブに入れる（Kuroco の README の配布物の形）。
const packOf = (version: string, o: PackOpt = {}): Buffer => gzipSync(tarOf([
  { path: "index.json", data: JSON.stringify({ schemaVersion: 1, plugins: { alpha: "plugins/alpha/manifest.json", beta: "plugins/beta/manifest.json" } }) },
  ...["alpha", "beta"].flatMap((id) => [
    { path: `plugins/${id}/manifest.json`, data: JSON.stringify(pluginManifest(id, version, o)) },
    { path: `plugins/${id}/index.mjs`, data: "export default { create() { return {} } }\n" },
  ]),
]));
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

type Row = { version: string; target: Target; archive: string; sha256: string; pluginIds: string[] };
const archives = new Map<string, Buffer>();
let rows: Row[] = [];
const publish = (version: string, o: { pack?: PackOpt; archive?: Buffer; listedSha?: string; rowTarget?: Target } = {}): void => {
  const bytes = o.archive ?? packOf(version, o.pack);
  archives.set(`/pack-${version}.tar.gz`, bytes);
  rows.push({ version, target: o.rowTarget ?? target, archive: `pack-${version}.tar.gz`, sha256: o.listedSha ?? sha(bytes), pluginIds: ["alpha", "beta"] });
};

let server: Server;
let origin = "";
let ca = "";
let SRC: { type: "https"; url: string };
before(async () => {
  const key = join(ROOT, "key.pem"), crt = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    if (req.url === "/versions.json") { res.writeHead(200); res.end(JSON.stringify({ schemaVersion: 1, versions: rows })); return; }
    const a = archives.get(req.url ?? "");
    if (a) { res.writeHead(200); res.end(a); } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  SRC = { type: "https", url: `${origin}/versions.json` };
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const settle = async (admin: { idle(): Promise<void> }): Promise<void> => { await admin.idle(); await new Promise((r) => setTimeout(r, 300)); };
function setup(name: string) {
  const d = join(ROOT, name); mkdirSync(d);
  const inspected: string[] = [];
  const real = createCenterKurocoPort({ storeDir: join(d, "kuroco"), catalogSources: () => store.snapshot().plugins.map((p) => p.source), credentials: () => ({ ca }) });
  const kuroco: KurocoPort = { ...real, inspectSource: (s, sig) => { inspected.push(s.versionListUrl); return real.inspectSource(s, sig); } };
  const dist = createCenterPluginDistribution({ kuroco, target });
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const up = startPluginUpdater({ store, distribution: dist, setTimer: () => ({}), clearTimer: () => {} });
  const admin = createPluginCatalogAdmin({ store, adopt: (r) => dist.adopt(r), distribution: dist, updater: up });
  return { store, admin, dist, up, inspected };
}
const ctx = (admin: unknown, client?: { kind: string; id: string }) => ({ client, services: { pluginCatalog: admin } }) as unknown as GraphqlContext;

describe("本物の Kuroco: 登録 → 版の検知 → 採用 → 状態", () => {
  it("2 つの pluginId を 1 つのアーカイブから登録し、ready・モデル・設定が出る。新しい版の検知で採用版が進む", async () => {
    rows = []; publish("1.0.0");
    const t = setup("flow");
    await t.admin.add({ pluginId: "alpha", source: SRC });
    await t.admin.add({ pluginId: "beta", source: SRC });
    await settle(t.admin);
    const l = t.admin.list();
    assert.deepEqual(l.plugins.map((p) => [p.pluginId, p.pluginVersion, p.state, p.lastError]), [["alpha", "1.0.0", "ready", null], ["beta", "1.0.0", "ready", null]]);
    assert.deepEqual(l.plugins[0]!.models, [{ id: "m-small", displayName: "Small" }, { id: "m-large", displayName: "Large", default: true }]);
    assert.deepEqual(l.plugins[0]!.execution!.modes, ["interactive", "worker"]);
    publish("1.1.0");
    await t.up.checkNow("alpha");
    await settle(t.admin);
    const a = t.admin.list().plugins.find((p) => p.pluginId === "alpha")!;
    assert.equal(a.pluginVersion, "1.1.0");
    assert.equal(a.state, "ready");
    assert.equal(a.updateError, null);
    assert.equal(t.admin.list().plugins.find((p) => p.pluginId === "beta")!.pluginVersion, "1.0.0");
  });

  it("対象が合わない版・壊れたアーカイブ・digest の不一致・default が無い版は採用せず、今の採用版を保つ（理由が出る）", async () => {
    rows = []; publish("1.0.0");
    const t = setup("keep");
    await t.admin.add({ pluginId: "alpha", source: SRC });
    await settle(t.admin);
    const cur = (): string => t.admin.list().plugins[0]!.pluginVersion!;
    assert.equal(cur(), "1.0.0");
    const cases: [string, Parameters<typeof publish>[1]][] = [
      ["1.1.0", { pack: { targets: [otherTarget] } }], // 版一覧は host の対象だが、配布物の manifest は別の対象だけ
      ["1.2.0", { archive: Buffer.from("これは tar.gz ではない") }],
      ["1.3.0", { listedSha: "0".repeat(64) }],
      ["1.4.0", { pack: { models: [{ id: "a", displayName: "A" }, { id: "b", displayName: "B" }] } }],
    ];
    for (const [v, o] of cases) {
      publish(v, o);
      await t.up.checkNow("alpha");
      await settle(t.admin);
      assert.equal(cur(), "1.0.0", `${v} は採用しない`);
      assert.equal(t.admin.list().plugins[0]!.state, "ready", "今の版は ready のまま");
    }
    const e = t.admin.list().plugins[0]!.updateError ?? "";
    assert.match(e, /1\.4\.0/);
    assert.match(e, /1\.3\.0/);
  });

  it("採用できる版が無い登録は追加が断られ、カタログに入らない", async () => {
    rows = []; publish("1.0.0", { listedSha: "f".repeat(64) });
    const t = setup("none");
    await t.admin.add({ pluginId: "alpha", source: SRC });
    await settle(t.admin);
    assert.equal(t.store.snapshot().plugins.length, 0);
    assert.equal(t.store.snapshot().revision, 0);
  });
});

describe("inspectSource は admin（desktop 種の client）の経路からだけ", () => {
  it("mcp 種・鍵無しの addAgentPlugin は FORBIDDEN で、Kuroco に一度も問い合わせない。desktop 種だけが登録前の source を確かめられる", async () => {
    rows = []; publish("1.0.0");
    const t = setup("auth");
    const add = (c: GraphqlContext) => (mutationResolvers as any).addAgentPlugin(null, { pluginId: "alpha", source: SRC }, c);
    for (const c of [ctx(t.admin), ctx(t.admin, { kind: "mcp", id: "m" })]) await assert.rejects(add(c), (e: any) => e.extensions?.code === "FORBIDDEN");
    assert.deepEqual(t.inspected, []);
    await add(ctx(t.admin, { kind: "desktop", id: "d" }));
    await settle(t.admin);
    assert.ok(t.inspected.length > 0);
    assert.equal(t.admin.list().plugins[0]!.state, "ready");
  });
  it("許していない origin（登録前でも、admin が確かめていない所）へは接続しない", async () => {
    const t = setup("deny");
    await assert.rejects(t.admin.add({ pluginId: "alpha", source: { type: "https", url: "https://127.0.0.1:1/versions.json" } }).then(() => settle(t.admin)).then(() => { if (t.store.snapshot().plugins.length) return; throw new Error("入らない"); }), /./);
  });
});

describe("追加の確認で足した origin は、その処理の間だけ許す", () => {
  const mk = (name: string, sources: () => { type: "https"; url: string }[]) => {
    const d = join(ROOT, name); mkdirSync(d);
    return createCenterKurocoPort({ storeDir: join(d, "kuroco"), catalogSources: sources, credentials: () => ({ ca }) });
  };
  const prep = (k: KurocoPort, version: string) => k.preparePlugin({ source: { versionListUrl: SRC.url }, version, target, expectedDigest: rows.find((r) => r.version === version)!.sha256 });
  const ksrc = () => ({ versionListUrl: SRC.url });
  it("処理の間は通り、成功でも失敗でも、終われば外れる（カタログに無ければ通らない）", async () => {
    rows = []; publish("1.0.0"); publish("1.1.0"); publish("1.2.0");
    const k = mk("extra1", () => []);
    await assert.rejects(prep(k, "1.0.0"));
    await k.withSourceAllowed!(ksrc(), async () => { await prep(k, "1.0.0"); });
    await assert.rejects(prep(k, "1.1.0"));
    await assert.rejects(k.withSourceAllowed!(ksrc(), async () => { await prep(k, "1.1.0"); throw new Error("登録に失敗"); }), /登録に失敗/);
    await assert.rejects(prep(k, "1.2.0"));
  });
  it("inspectSource の後も許しは残らない", async () => {
    rows = []; publish("1.0.0");
    const k = mk("extra2", () => []);
    assert.ok((await k.inspectSource(ksrc())).length > 0);
    await assert.rejects(prep(k, "1.0.0"));
  });
  it("カタログから削除した source の origin は、後で通らない", async () => {
    rows = []; publish("1.0.0"); publish("1.1.0");
    let list: { type: "https"; url: string }[] = [SRC];
    const k = mk("extra3", () => list);
    await prep(k, "1.0.0");
    list = [];
    await assert.rejects(prep(k, "1.1.0"));
  });
});
