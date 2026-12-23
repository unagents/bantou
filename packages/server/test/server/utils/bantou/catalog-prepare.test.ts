import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import type { KurocoPrepareHost } from "@agent-hand/bantou-agent-bridge/kuroco";
import { createCatalogPreparer, hostTarget, pickArtifact } from "../../../../server/utils/bantou/catalog-prepare";
import type { CatalogCopy } from "../../../../server/utils/bantou/catalog-store";

// 隔離 HTTPS（127.0.0.1 の ephemeral port・自己署名）に版一覧と合成パックを置く（test の中で作る）。
const WORK = join(import.meta.dirname, `prepare-${process.pid}.test-tmp`);
const NUL = String.fromCharCode(0);
const VERSION = "1.0.0";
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

// パックのルートの中身を tar.gz にする（索引・manifest・ESM の入口）。入口は import されると globalThis に印を付ける。
const manifest = {
  schemaVersion: 1, pluginId: "synthetic-host", version: VERSION, contractVersion: 1, entrypoint: "plugins/a/index.mjs",
  capabilities: { modes: [{ id: "chat", send: false }], resume: false },
  targets: [target],
  models: [{ id: "m-small", displayName: "Small", default: true }, { id: "m-large", displayName: "Large" }],
  settings: {},
};
const packFiles = [
  { path: "index.json", data: JSON.stringify({ schemaVersion: 1, plugins: { "synthetic-host": "plugins/a/manifest.json" } }) },
  { path: "plugins/a/manifest.json", data: JSON.stringify(manifest) },
  { path: "plugins/a/index.mjs", data: "(globalThis.__bantouKurocoLoaded ??= []).push('loaded')\nexport default { create() { return {} } }\n" },
];
const archive = gzipSync(tarOf(packFiles));
const sha256 = createHash("sha256").update(archive).digest("hex");


let server: Server;
let origin = "";
let ca = "";
let archiveHits = 0;
let badSha = false;
const wait = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 25)); };

before(async () => {
  mkdirSync(WORK, { recursive: true });
  const key = join(WORK, "key.pem");
  const crt = join(WORK, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  const list = JSON.stringify({ schemaVersion: 1, versions: [{ version: VERSION, target, archive: "pack-1.0.0.tar.gz", sha256, pluginIds: ["synthetic-host"] }] });
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    if (req.url === "/versions.json") { res.writeHead(200); res.end(list); }
    else if (req.url === "/pack-1.0.0.tar.gz") { archiveHits++; res.writeHead(200); res.end(badSha ? Buffer.from("garbage") : archive); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(WORK, { recursive: true, force: true });
});

const entry = (pluginId: string, over: Record<string, unknown> = {}) => ({
  pluginId, enabled: true, source: { type: "https", url: `${origin}/versions.json` }, pluginVersion: VERSION,
  artifacts: [{ target, artifactId: "pack-1.0.0.tar.gz", sha256 }], contractVersion: "1.0.0",
  execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 }, ...over,
});
const copy = (...plugins: Record<string, unknown>[]): CatalogCopy => ({ catalogId: "c", revision: 1, center: "center", body: { plugins: plugins as never } });
const mk = (name: string) => createCatalogPreparer({ storeDir: join(WORK, name), credentials: () => ({ ca }), schedule: () => () => {}, log: () => {} });

describe("事前配置（Kuroco の preparePlugin）", () => {
  it("合う artifacts の行で準備し ready。ref はメモリのみ。コードは走らない。同じ版は合流する", async () => {
    const p = mk("ok");
    let changes = 0;
    p.onChange(() => changes++);
    const c = copy(entry("synthetic-host"), entry("synthetic-host-2", { enabled: false }));
    p.reconcile(c);
    assert.deepEqual(p.states(c).map((s) => s.state), ["preparing"]);
    await wait(() => p.states(c)[0]?.state !== "preparing");
    assert.deepEqual(p.states(c), [{ pluginId: "synthetic-host", pluginVersion: VERSION, state: "ready" }]);
    assert.ok(p.ref("synthetic-host"));
    assert.equal(p.ref("synthetic-host-2"), undefined);
    assert.equal((globalThis as { __bantouKurocoLoaded?: unknown }).__bantouKurocoLoaded, undefined);
    assert.ok(changes >= 1);
    p.stop();
  });

  it("同じ（pluginId・版・対象・sha256）の準備は 1 件に合流する", async () => {
    const before = archiveHits;
    const p = mk("join");
    const c = copy(entry("synthetic-host"));
    p.reconcile(c);
    p.reconcile(c);
    p.reconcile(copy(entry("synthetic-host")));
    await wait(() => p.states(c)[0]?.state === "ready");
    assert.equal(archiveHits - before, 1);
    p.stop();
  });

  it("失敗は failed + 理由（資格を含まない）。対象に合う行が無ければ対象非対応", async () => {
    badSha = false;
    const p = mk("bad");
    const bad = copy(entry("synthetic-host", { artifacts: [{ target, artifactId: "pack-1.0.0.tar.gz", sha256: "b".repeat(64) }] }));
    p.reconcile(bad);
    await wait(() => p.states(bad)[0]?.state === "failed");
    const s = p.states(bad)[0]!;
    assert.equal(s.state, "failed");
    assert.ok(s.reason && s.reason.length > 0 && s.reason.length <= 500, s.reason);
    assert.equal(p.ref("synthetic-host"), undefined);
    const other = copy(entry("synthetic-host", { artifacts: [{ target: { os: "linux", cpu: "x64", libc: target.libc === "glibc" ? "musl" : "glibc" }, artifactId: "a.tar.gz", sha256 }] }));
    const q = mk("none");
    q.reconcile(other);
    assert.match(q.states(other)[0]!.reason ?? "", /対象非対応/);
    assert.equal(pickArtifact(other.body.plugins[0] as never, target), undefined);
    assert.equal((globalThis as { __bantouKurocoLoaded?: unknown }).__bantouKurocoLoaded, undefined);
    p.stop(); q.stop();
  });
});

describe("1 つの Kuroco instance・複数の origin", () => {
  it("store は 1 つ。別 origin の 2 つの source を同じ instance で準備できる", async () => {
    const second = createServer({ key: readFileSync(join(WORK, "key.pem")), cert: ca }, (req, res) => {
      if (req.url === "/versions.json") { res.writeHead(200); res.end(JSON.stringify({ schemaVersion: 1, versions: [{ version: VERSION, target, archive: "pack-1.0.0.tar.gz", sha256, pluginIds: ["synthetic-host"] }] })); }
      else if (req.url === "/pack-1.0.0.tar.gz") { res.writeHead(200); res.end(archive); }
      else { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((ok) => second.listen(0, "127.0.0.1", () => ok()));
    const origin2 = `https://127.0.0.1:${(second.address() as AddressInfo).port}`;
    try {
      const p = mk("multi");
      const c = copy(entry("synthetic-host"), entry("synthetic-host-b", { source: { type: "https", url: `${origin2}/versions.json` } }));
      p.reconcile(c);
      await wait(() => p.states(c).length === 2 && p.states(c).every((s) => s.state !== "preparing"));
      // synthetic-host-b の pluginIds は synthetic-host なので Kuroco が pluginId 違いを断る場合もある。両 origin に届いた事（許された事）を見る
      assert.equal(p.states(c).find((s) => s.pluginId === "synthetic-host")?.state, "ready");
      assert.ok(!/origin|許/.test(p.states(c).find((s) => s.pluginId === "synthetic-host-b")?.reason ?? ""), "2 つ目の origin も許される");
      assert.deepEqual(readdirSync(join(WORK, "multi")).filter((n) => /127\.0\.0\.1/.test(n)), [], "origin ごとの dir は作らない");
      p.stop();
    } finally {
      await new Promise<void>((ok) => { second.closeAllConnections?.(); second.close(() => ok()); });
    }
  });
});

describe("日次の新版の先取り", () => {
  const row = (version: string, over: Record<string, unknown> = {}): never => ({ version, target, archive: `p-${version}.tgz`, sha256: "a".repeat(64), pluginIds: ["x"], ...over }) as never;
  function fake(versions: unknown[], opts: { failFirst?: boolean } = {}) {
    const prepared: string[] = [];
    let inspects = 0;
    let fail = opts.failFirst === true;
    const host: KurocoPrepareHost = {
      async inspectSource() { inspects++; return versions as never; },
      async preparePlugin(req) {
        if (req.version === "1.0.0") return { info: {} as never, ref: {} as never };
        await new Promise((r) => setTimeout(r, 10));
        if (fail) { fail = false; throw new Error("boom"); }
        prepared.push(req.version);
        return { info: {} as never, ref: {} as never };
      },
      listModels: () => [],
    };
    return { host, prepared, inspects: () => inspects };
  }
  const x = (v = "1.0.0") => entry("x", { pluginVersion: v });
  const mkf = (host: KurocoPrepareHost, timers?: (() => void)[]) => createCatalogPreparer({ storeDir: join(WORK, "f"), host, schedule: (fn) => { timers?.push(fn); return () => {}; }, log: () => {} });

  it("新しい安定版だけを置く（prerelease・古い版・対象外・pluginId 違いは置かない）。一番新しい物を選ぶ", async () => {
    const f = fake([
      row("2.0.0-beta.1"), row("0.9.0"), row("1.0.0"), row("3.0.0", { target: { os: "plan9", cpu: target.cpu } }), row("4.0.0", { pluginIds: ["other"] }),
      row("1.2.0"), row("1.10.0"), row("1.9.0"),
    ]);
    const p = mkf(f.host);
    p.reconcile(copy(x()));
    const r = await p.prefetchNow();
    assert.deepEqual(r.map((v) => v.pluginVersion), ["1.10.0"]);
    assert.deepEqual(f.prepared, ["1.10.0"]);
    p.stop();
  });

  it("採用版・catalog-state・コピーを変えない", async () => {
    const f = fake([row("1.5.0")]);
    const p = mkf(f.host);
    const c = copy(x());
    const snap = JSON.stringify(c);
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    let changes = 0;
    p.onChange(() => changes++);
    await p.prefetchNow();
    assert.equal(JSON.stringify(c), snap);
    assert.deepEqual(p.states(c), [{ pluginId: "x", pluginVersion: "1.0.0", state: "ready" }]);
    assert.equal(changes, 0);
    assert.deepEqual(p.prefetched().map((v) => v.pluginVersion), ["1.5.0"]);
    p.stop();
  });

  it("失敗は今の配置を壊さず、次の日次でやり直す", async () => {
    const f = fake([row("1.5.0")], { failFirst: true });
    const timers: (() => void)[] = [];
    const p = mkf(f.host, timers);
    const c = copy(x());
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    const refBefore = p.ref("x");
    assert.ok(refBefore);
    p.startPrefetch();
    assert.equal(timers.length, 1);
    timers.shift()!(); // 起動の後の 1 回（失敗）
    await wait(() => timers.length === 1);
    assert.deepEqual(p.prefetched(), []);
    assert.equal(p.ref("x"), refBefore);
    assert.equal(p.states(c)[0]!.state, "ready");
    timers.shift()!(); // 次の日次
    await wait(() => p.prefetched().length === 1);
    assert.deepEqual(f.prepared, ["1.5.0"]);
    assert.equal(f.inspects(), 2);
    p.stop();
  });

  it("clear で slots・ref・先取り・許す配布元を空にする", async () => {
    const f = fake([row("1.5.0")]);
    const p = mkf(f.host);
    const c = copy(x());
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    await p.prefetchNow();
    assert.ok(p.ref("x"));
    assert.equal(p.prefetched().length, 1);
    p.clear();
    assert.equal(p.ref("x"), undefined);
    assert.deepEqual(p.prefetched(), []);
    assert.deepEqual(p.states(c), []);
    assert.deepEqual(await p.prefetchNow(), []);
    p.stop();
  });

  it("先取りの途中で clear したら、終わった後も prefetched に戻らない", async () => {
    const f = fake([row("1.5.0")]);
    const p = mkf(f.host);
    const c = copy(x());
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    const running = p.prefetchNow();
    await new Promise((r) => setTimeout(r, 2));
    p.clear();
    assert.deepEqual(await running, []);
    assert.deepEqual(p.prefetched(), []);
    p.stop();
  });

  it("同じ物の準備は合流する", async () => {
    const f = fake([row("1.5.0")]);
    const p = mkf(f.host);
    p.reconcile(copy(x()));
    await Promise.all([p.prefetchNow(), p.prefetchNow(), p.prefetchNow()]);
    assert.deepEqual(f.prepared, ["1.5.0"]);
    p.stop();
  });

  it("無効な entry は先取りしない", async () => {
    const f = fake([row("1.5.0")]);
    const p = mkf(f.host);
    p.reconcile(copy(entry("x", { enabled: false })));
    assert.deepEqual(await p.prefetchNow(), []);
    assert.equal(f.inspects(), 0);
    p.stop();
  });
});

describe("ready の通知（SDK の台帳への配置の入口）", () => {
  it("採用版が ready になった時に entry と成果物を知らせる。通知が投げても ready のまま", async () => {
    badSha = false;
    const seen: string[] = [];
    const p = createCatalogPreparer({ storeDir: join(WORK, "ready-ok"), credentials: () => ({ ca }), schedule: () => () => {}, log: () => {}, onReady: (r) => { seen.push(`${r.entry.pluginId}@${r.entry.pluginVersion} ${r.artifact.artifactId} ${r.artifact.sha256}`); throw new Error("boom"); } });
    const c = copy(entry("synthetic-host"));
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state !== "preparing");
    assert.deepEqual(p.states(c), [{ pluginId: "synthetic-host", pluginVersion: VERSION, state: "ready" }]);
    assert.deepEqual(seen, [`synthetic-host@${VERSION} pack-1.0.0.tar.gz ${sha256}`]);
    p.stop();
  });

  it("準備が failed の時は知らせない", async () => {
    badSha = false;
    const seen: string[] = [];
    const p = createCatalogPreparer({ storeDir: join(WORK, "ready-bad"), credentials: () => ({ ca }), schedule: () => () => {}, log: () => {}, onReady: (r) => { seen.push(r.entry.pluginId); } });
    const c = copy(entry("synthetic-host", { artifacts: [{ target, artifactId: "pack-1.0.0.tar.gz", sha256: "b".repeat(64) }] }));
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state !== "preparing");
    assert.equal(p.states(c)[0]?.state, "failed");
    assert.deepEqual(seen, []);
    p.stop();
  });
});
