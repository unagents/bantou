// 本物の Kuroco（固定 SDK @kuroco/runtime）に対する事前配置の test。隔離 HTTPS（127.0.0.1 の ephemeral port・自己署名）に合成 archive を置く。
// 公開 singleton（kuroco）には触れない: 試験専用の別 instance（createIsolatedSdkForTest）を使い、自己署名の CA はその instance だけに渡す。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { createCatalogPreparer, hostTarget, type CatalogPreparer } from "../../../../server/utils/bantou/catalog-prepare";
import type { CatalogCopy } from "../../../../server/utils/bantou/catalog-store";

interface IsolatedSdk {
  readonly agents: Record<string, { models: { key: string; value: string }[]; defaultModel: string }>;
  listAgents(): string[];
  loadAgent(url: string, options?: { sha256?: string; baseDir?: string }): Promise<void>;
  configure(baseDir: string): void;
}
interface Isolated { sdk: IsolatedSdk; setTestOverrides(config: { resolveSourceAccess?: (url: string) => unknown } | null): void }

const ROOT = mkdtempSync(join(tmpdir(), "bantou-84-real-kuroco-"));
const NUL = String.fromCharCode(0);
const target = hostTarget();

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
/** 1 つの agent（alpha）を持つ合成 archive。版ごとに中身（= SHA-256）が変わる。 */
const packOf = (version: string): Buffer => gzipSync(tarOf([
  { path: "manifest.json", data: JSON.stringify({ version, agents: { alpha: { entry: "index.mjs", models: [{ key: "small", value: "m-small" }], defaultModel: "small" } } }) },
  { path: "index.mjs", data: `export const version = ${JSON.stringify(version)};\n` },
]));
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

const served = new Map<string, Buffer>();
let server: Server;
let origin = "";
let ca = "";
let createIsolatedSdkForTest: () => Isolated;

before(async () => {
  const key = join(ROOT, "key.pem"), crt = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    const a = served.get(req.url ?? "");
    if (a) { res.writeHead(200); res.end(a); } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // sdk.js は package の exports に無い（試験専用の口）。file の URL で読む
  const file = join(import.meta.dirname, "../../../../node_modules/@kuroco/runtime/dist/src/sdk.js");
  ({ createIsolatedSdkForTest } = (await import(pathToFileURL(file).href)) as { createIsolatedSdkForTest: () => Isolated });
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const entry = (pluginVersion: string, artifactId: string, sha256: string) => ({
  pluginId: "synthetic-host", enabled: true, source: { type: "https", url: `${origin}/versions.json` }, pluginVersion,
  artifacts: [{ target, artifactId, sha256 }], contractVersion: "1.0.0",
  execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 },
});
const copy = (revision: number, e: Record<string, unknown>): CatalogCopy => ({ catalogId: "c", revision, center: "center", body: { plugins: [e] as never } });
const settled = async (p: CatalogPreparer, c: CatalogCopy) => {
  for (let i = 0; i < 500 && p.states(c)[0]?.state === "preparing"; i++) await new Promise((r) => setTimeout(r, 10));
  return p.states(c)[0]!;
};
function setup(name: string) {
  const workspace = join(ROOT, name);
  mkdirSync(workspace);
  const iso = createIsolatedSdkForTest();
  iso.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }) });
  const p = createCatalogPreparer({ storeDir: join(workspace, "plugin-store"), sdk: iso.sdk, schedule: () => () => {}, log: () => {} });
  const registry = (): string => readFileSync(join(workspace, ".kuroco", "agents.json"), "utf8");
  const placed = (digest: string): boolean => existsSync(join(workspace, ".kuroco", "agents", digest, "index.mjs"));
  return { workspace, sdk: iso.sdk, p, registry, placed };
}

describe("本物の Kuroco: 受信した採用版の事前配置", () => {
  it("採用版の archive を <workspace>/.kuroco に配置・登録し ready。configure(baseDir) 後の照会に agent 名とモデルが出る", async () => {
    const v1 = packOf("1.0.0");
    served.set("/a/pack.tar.gz", v1);
    const t = setup("place");
    const c = copy(1, entry("1.0.0", "a/pack.tar.gz", sha(v1)));
    t.p.reconcile(c);
    assert.deepEqual(await settled(t.p, c), { pluginId: "synthetic-host", pluginVersion: "1.0.0", state: "ready" });
    assert.ok(t.placed(sha(v1)));
    assert.ok(t.registry().includes(sha(v1)));
    assert.equal(existsSync(join(t.workspace, "plugin-store")), false);
    assert.deepEqual(t.p.ref("synthetic-host"), { pluginId: "synthetic-host", pluginVersion: "1.0.0", sha256: sha(v1), archiveUrl: `${origin}/a/pack.tar.gz`, baseDir: t.workspace });
    // 照会はこの試験の別 instance に対してだけ configure する（公開 singleton は切り替えない）
    t.sdk.configure(t.workspace);
    assert.deepEqual(t.sdk.listAgents(), ["alpha"]);
    assert.equal(t.sdk.agents["alpha"]?.defaultModel, "small");
    assert.deepEqual(t.sdk.agents["alpha"]?.models.map((m) => m.key), ["small"]);
    t.p.stop();
  });

  it("同じ archive URL で SHA-256 が変わった採用版は登録が進み、前の版の配置は残る", async () => {
    const v1 = packOf("1.0.0"), v2 = packOf("1.1.0");
    served.set("/b/pack.tar.gz", v1);
    const t = setup("same-url");
    const c1 = copy(1, entry("1.0.0", "b/pack.tar.gz", sha(v1)));
    t.p.reconcile(c1);
    assert.equal((await settled(t.p, c1)).state, "ready");
    served.set("/b/pack.tar.gz", v2);
    const c2 = copy(2, entry("1.1.0", "b/pack.tar.gz", sha(v2)));
    t.p.reconcile(c2);
    assert.deepEqual(await settled(t.p, c2), { pluginId: "synthetic-host", pluginVersion: "1.1.0", state: "ready" });
    assert.ok(t.registry().includes(sha(v2)));
    assert.equal(t.registry().includes(sha(v1)), false);
    assert.ok(t.placed(sha(v2)));
    assert.ok(t.placed(sha(v1)));
    assert.equal(t.p.ref("synthetic-host")?.sha256, sha(v2));
    t.p.stop();
  });

  it("別の archive URL の採用版は Kuroco が agent_name_taken で拒否し failed。登録と配置は前の版のまま", async () => {
    const v1 = packOf("1.0.0"), v2 = packOf("2.0.0");
    served.set("/c/pack-1.0.0.tar.gz", v1);
    served.set("/c/pack-2.0.0.tar.gz", v2);
    const t = setup("other-url");
    const c1 = copy(1, entry("1.0.0", "c/pack-1.0.0.tar.gz", sha(v1)));
    t.p.reconcile(c1);
    assert.equal((await settled(t.p, c1)).state, "ready");
    const before = t.registry();
    const c2 = copy(2, entry("2.0.0", "c/pack-2.0.0.tar.gz", sha(v2)));
    t.p.reconcile(c2);
    const s = await settled(t.p, c2);
    assert.equal(s.state, "failed");
    assert.equal(s.pluginVersion, "2.0.0");
    assert.match(s.reason ?? "", /agent_name_taken/);
    assert.equal(t.registry(), before);
    assert.ok(t.placed(sha(v1)));
    assert.equal(t.p.ref("synthetic-host"), undefined);
    t.p.stop();
  });

  it("カタログの sha256 と archive の中身が合わなければ failed（sha256_mismatch）で、何も登録しない", async () => {
    served.set("/d/pack.tar.gz", packOf("1.0.0"));
    const t = setup("mismatch");
    const c = copy(1, entry("1.0.0", "d/pack.tar.gz", "0".repeat(64)));
    t.p.reconcile(c);
    const s = await settled(t.p, c);
    assert.equal(s.state, "failed");
    assert.match(s.reason ?? "", /sha256_mismatch/);
    assert.equal(existsSync(join(t.workspace, ".kuroco", "agents.json")), false);
    assert.equal(t.p.ref("synthetic-host"), undefined);
    t.p.stop();
  });
});
