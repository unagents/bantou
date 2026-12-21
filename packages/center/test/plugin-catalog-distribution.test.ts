import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fileReadConfig, type Http } from "@agent-hand/bantou-agent-bridge/distribution";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const TARGET = "linux-x64-gnu";
const ROOT = mkdtempSync(join(process.cwd(), ".tmp-pcd-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8"); h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
  h.write(size.toString(8).padStart(11, "0") + "\0", 124); h.write("00000000000\0", 136); h.fill(" ", 148, 156); h.write("0", 156);
  h.write("ustar\0", 257); h.write("00", 263);
  let sum = 0; for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function pack(version: string): Buffer {
  const m = {
    manifestVersion: 1, pluginId: "demo", version, contractVersion: "1.0.0", targets: [TARGET],
    runtimes: [{ name: "node", range: ">=22" }], entrypoint: { path: "dist/index.js", kind: "node-module" },
    capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
    models: { models: [{ id: "m1", label: "Model One" }, { id: "m2", label: "Model Two" }], defaultModelId: "m2" },
    settings: { schemaVersion: 1, fields: [{ key: "effort", type: "enum", default: "mid", values: ["low", "mid", "high"] }, { key: "verbose", type: "boolean", default: false }] },
  };
  const parts: Buffer[] = [];
  for (const e of [{ name: "package/bantou-plugin.json", data: JSON.stringify(m) }, { name: "package/dist/index.js", data: "export {}\n" }]) {
    const d = Buffer.from(e.data);
    parts.push(header(e.name, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** 偽の registry。tarball の integrity を bad にした版は検証に落ちる。 */
function registry(vs: Record<string, { bytes: Buffer; bad?: boolean }>, seen: Array<string | undefined> = []): Http {
  const versions: Record<string, unknown> = {};
  for (const [v, x] of Object.entries(vs)) {
    versions[v] = { name: "@bantou/demo", version: v, dist: { tarball: `https://registry.npmjs.org/@bantou/demo/-/bantou-demo-${v}.tgz`, integrity: `sha512-${createHash("sha512").update(x.bad ? "other" : x.bytes).digest("base64")}` } };
  }
  return async (req) => {
    seen.push(req.headers.authorization);
    const u = new URL(req.url);
    if (u.pathname === "/@bantou%2fdemo") return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ versions })) };
    const m = /bantou-demo-(.+)\.tgz$/.exec(u.pathname);
    if (m && vs[m[1]!]) return { status: 200, headers: {}, body: vs[m[1]!]!.bytes };
    return { status: 404, headers: {}, body: new Uint8Array() };
  };
}
const SRC = { type: "npm", registry: "npmjs", package: "@bantou/demo" };
const mk = (http: Http, credentials?: ReturnType<typeof fileReadConfig>) => {
  const d = dir();
  const dist = createCenterPluginDistribution({ cacheRoot: join(d, "cache"), tmpRoot: join(d, "tmp"), http, target: TARGET, ...(credentials ? { credentials } : { credentials: async () => undefined }) });
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const admin = createPluginCatalogAdmin({ store, adopt: (r) => dist.adopt(r), distribution: dist });
  return { d, dist, store, admin };
};
const settle = async (admin: { idle(): Promise<void> }) => { await admin.idle(); await new Promise((r) => setTimeout(r, 100)); };

describe("Center の版の採用と準備", () => {
  it("追加 → 最新の安定版を採用 → revision +1・項目が入る → 準備で ready・モデルと設定スキーマが一覧に出る", async () => {
    const b1 = pack("1.0.0"), b2 = pack("1.2.0"), bpre = pack("2.0.0-beta.1");
    const t = mk(registry({ "1.0.0": { bytes: b1 }, "1.2.0": { bytes: b2 }, "2.0.0-beta.1": { bytes: bpre } }));
    const v0 = await t.admin.add({ pluginId: "demo", source: SRC });
    assert.equal(v0.revision, 0);
    await settle(t.admin);
    const c = t.store.snapshot();
    assert.equal(c.revision, 1);
    const p = c.plugins[0]!;
    assert.equal(p.pluginVersion, "1.2.0");
    assert.deepEqual(p.artifacts, [{ target: TARGET, artifactId: "bantou-demo-1.2.0.tgz", sha256: sha(b2) }]);
    assert.deepEqual(p.execution, { modes: ["interactive", "worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: { effort: "mid", verbose: false } });
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "ready");
    assert.equal(e.lastError, null);
    assert.deepEqual(e.models, { models: [{ id: "m1", label: "Model One" }, { id: "m2", label: "Model Two" }], defaultModelId: "m2" });
    assert.equal(e.settingsSchema!.fields[0]!.key, "effort");
    assert.ok(t.dist.status({ pluginId: "demo", pluginVersion: "1.2.0" })?.state === "ready");
    // GraphQL の一覧にも出る
    const g = (queryResolvers as any).agentPluginCatalog(null, {}, { services: { pluginCatalog: t.admin } } as unknown as GraphqlContext);
    assert.equal(g.plugins[0].models.defaultModelId, "m2");
  });

  it("検証に落ちる版しか無い時は失敗（理由つき）で、カタログは変わらない（採用待ちのまま）", async () => {
    const t = mk(registry({ "1.0.0": { bytes: pack("1.0.0"), bad: true } }));
    await t.admin.add({ pluginId: "demo", source: SRC });
    await t.admin.idle();
    assert.equal(t.store.snapshot().revision, 0);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "failed");
    assert.match(e.lastError!, /1\.0\.0/);
    assert.equal(e.models, null);
  });

  it("新しい版が検証に落ちる時は、検証できた次の版を採用する（落ちた版は採用しない）", async () => {
    const t = mk(registry({ "1.0.0": { bytes: pack("1.0.0") }, "1.1.0": { bytes: pack("1.1.0"), bad: true } }));
    await t.admin.add({ pluginId: "demo", source: SRC });
    await settle(t.admin);
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
  });

  it("資格は Center の host の読み取り設定（file）から取り、registry の host にだけ付く", async () => {
    const d = dir();
    const cfg = join(d, "package-read.json");
    writeFileSync(cfg, JSON.stringify({ version: 1, hosts: { "registry.npmjs.org": { token: "tok-123" } } }));
    chmodSync(cfg, 0o600);
    const seen: Array<string | undefined> = [];
    const t = mk(registry({ "1.0.0": { bytes: pack("1.0.0") } }, seen), fileReadConfig(cfg));
    await t.admin.add({ pluginId: "demo", source: SRC });
    await settle(t.admin);
    assert.equal(t.store.snapshot().revision, 1);
    assert.ok(seen.length >= 2 && seen.every((a) => a === "Bearer tok-123"));
  });

  it("公式の宣言の初回登録の後に準備が走る（bootstrap の prepare に配線）", async () => {
    const b = pack("1.0.0");
    const t = mk(registry({ "1.0.0": { bytes: b } }));
    const decl = { pluginId: "demo", enabled: true, source: SRC, pluginVersion: "1.0.0", contractVersion: "1.0.0",
      artifacts: [{ target: TARGET, artifactId: "bantou-demo-1.0.0.tgz", sha256: sha(b) }],
      execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} } } as never;
    const h = bootstrapPluginCatalog({ file: join(t.d, "official.json"), declarations: [decl], prepare: (p) => t.dist.prepare(p), backoffBaseMs: 10_000 });
    assert.equal(h.statuses()[0]!.state, "not-installed");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.statuses()[0]!.state, "ready");
    assert.equal(t.dist.status({ pluginId: "demo", pluginVersion: "1.0.0" })?.state, "ready");
    assert.ok(t.dist.manifestOf({ pluginId: "demo", pluginVersion: "1.0.0" }));
    h.close();
  });
});
