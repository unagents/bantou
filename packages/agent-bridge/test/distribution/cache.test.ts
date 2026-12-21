import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, utimesSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { READY_MARKER_FILE, VersionCache } from "../../src/distribution/index.ts";
import { TARGET, entry, pack, world } from "./cache-fixture.ts";

const ROOT = join(import.meta.dirname, ".tmp-cache-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const d = join(ROOT, `c${++n}`); mkdirSync(d, { recursive: true }); return d; };
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
const P140 = pack("1.4.0");
const P150 = pack("1.5.0");

function child(root: string, counter: string, version: string): Promise<{ status: string; fetched: boolean }> {
  const isBun = "Bun" in globalThis;
  const args = [...(isBun ? [] : ["--import", "tsx"]), join(import.meta.dirname, "cache-child.ts"), root, counter, version];
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => (code === 0 ? res(JSON.parse(out.trim().split("\n").pop()!)) : rej(new Error(`child exit ${code}: ${err}`))));
  });
}

describe("version cache (#82)", () => {
  test("1. concurrent prepare in one process fetches once", async () => {
    const root = fresh(), counter = join(root, "count");
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }, { counterFile: counter, delayMs: 100 }) });
    const rs = await Promise.all([1, 2, 3, 4].map(() => cache.prepare(entry("1.4.0", P140), TARGET)));
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).filter((l) => l === "1.4.0").length, 1);
    assert.equal(cache.resolve("demo", "1.4.0", TARGET), join(root, "demo", "1.4.0", TARGET));
  });

  test("2. concurrent prepare across processes fetches once (file lock)", async () => {
    const root = fresh(), counter = join(root, "count");
    const rs = await Promise.all([child(root, counter, "1.4.0"), child(root, counter, "1.4.0"), child(root, counter, "1.4.0")]);
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).length, 1);
    assert.equal(rs.filter((r) => r.fetched).length, 1);
  });

  test("3. a dead or stale lock owner is recovered", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    writeFileSync(join(root, ".locks", "demo__1.4.0__linux-x64-gnu.lock"), `2147483646:${Date.now()}:x`);
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }), lockPollMs: 10 });
    assert.equal((await cache.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
    // 生きている持ち主（自分）の古い lock は staleMs 超過で回復
    const root2 = fresh();
    mkdirSync(join(root2, ".locks"), { recursive: true });
    writeFileSync(join(root2, ".locks", "demo__1.4.0__linux-x64-gnu.lock"), `${process.pid}:0:x`);
    const c2 = new VersionCache(root2, { fetch: world({ "1.4.0": P140 }), lockPollMs: 10, lockStaleMs: 0 });
    assert.equal((await c2.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
  });

  test("4. failure removes only the temp dir and keeps the old version", async () => {
    const root = fresh();
    const ok = new VersionCache(root, { fetch: world({ "1.4.0": P140 }) });
    assert.equal((await ok.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
    const bad = new VersionCache(root, { fetch: world({ "1.5.0": P150 }, { fail: () => true }) });
    const r = await bad.prepare(entry("1.5.0", P150), TARGET);
    assert.equal(r.status, "failed");
    if (r.status === "failed") assert.match(r.reason, /http-error|500/);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
    assert.equal(bad.resolve("demo", "1.5.0", TARGET), undefined);
    assert.equal(bad.resolve("demo", "1.4.0", TARGET), join(root, "demo", "1.4.0", TARGET));
    assert.ok(existsSync(join(root, "demo", "1.4.0", TARGET, "dist", "index.js")));
    // lock も残らない
    assert.deepEqual(readdirSync(join(root, ".locks")), []);
  });

  test("5. resolving 1.4.0 is unaffected while 1.5.0 is being prepared", async () => {
    const root = fresh();
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140, "1.5.0": P150 }, { delayMs: 300 }) });
    assert.equal((await cache.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
    const pending = cache.prepare(entry("1.5.0", P150), TARGET);
    assert.equal(cache.resolve("demo", "1.5.0", TARGET), undefined);
    assert.equal(cache.resolve("demo", "1.4.0", TARGET), join(root, "demo", "1.4.0", TARGET));
    assert.match(readFileSync(join(cache.resolve("demo", "1.4.0", TARGET)!, "dist", "index.js"), "utf8"), /1\.4\.0/);
    assert.equal((await pending).status, "ready");
    assert.equal(cache.resolve("demo", "1.4.0", TARGET), join(root, "demo", "1.4.0", TARGET));
    assert.equal(cache.resolve("demo", "1.5.0", TARGET), join(root, "demo", "1.5.0", TARGET));
  });

  test("6. a dir without a marker, or a damaged one, is not used and not overwritten", async () => {
    const root = fresh();
    const dir = join(root, "demo", "1.4.0", TARGET);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist", "index.js"), "evil");
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }) });
    assert.equal(cache.resolve("demo", "1.4.0", TARGET), undefined);
    const r = await cache.prepare(entry("1.4.0", P140), TARGET);
    assert.equal(r.status, "failed");
    assert.equal(readFileSync(join(dir, "dist", "index.js"), "utf8"), "evil");
    assert.ok(!existsSync(join(dir, READY_MARKER_FILE)));
    assert.deepEqual(existsSync(join(root, ".tmp")) ? readdirSync(join(root, ".tmp")) : [], []);
    // 壊れた印・欠けた file
    const root2 = fresh();
    const c2 = new VersionCache(root2, { fetch: world({ "1.4.0": P140 }) });
    await c2.prepare(entry("1.4.0", P140), TARGET);
    const d2 = join(root2, "demo", "1.4.0", TARGET);
    rmSync(join(d2, "dist", "index.js"));
    assert.equal(c2.resolve("demo", "1.4.0", TARGET), undefined);
    const root3 = fresh();
    const c3 = new VersionCache(root3, { fetch: world({ "1.4.0": P140 }) });
    await c3.prepare(entry("1.4.0", P140), TARGET);
    writeFileSync(join(root3, "demo", "1.4.0", TARGET, READY_MARKER_FILE), "{broken");
    assert.equal(c3.resolve("demo", "1.4.0", TARGET), undefined);
  });

  test("7. a ready dir is not overwritten; a catalog hash mismatch fails and keeps it", async () => {
    const root = fresh();
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }) });
    await cache.prepare(entry("1.4.0", P140), TARGET);
    const f = join(root, "demo", "1.4.0", TARGET, "dist", "index.js");
    const before = readFileSync(f, "utf8");
    const again = await cache.prepare(entry("1.4.0", P140), TARGET);
    assert.ok(again.status === "ready" && !again.fetched);
    const other = pack("1.4.0", [{ name: "package/extra.js", data: "x" }]);
    const r = await new VersionCache(root, { fetch: world({ "1.4.0": other }) }).prepare(entry("1.4.0", other), TARGET);
    assert.equal(r.status, "failed");
    assert.equal(readFileSync(f, "utf8"), before);
    assert.ok(!existsSync(join(root, "demo", "1.4.0", TARGET, "extra.js")));
  });

  test("8. unsafe path segments are refused", async () => {
    const root = fresh();
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }) });
    const e = { ...entry("1.4.0", P140), pluginId: "../x" };
    assert.equal((await cache.prepare(e, TARGET)).status, "failed");
    assert.equal(cache.resolve("../x", "1.4.0", TARGET), undefined);
  });

  test("heartbeat keeps a live owner's lock from being taken", async () => {
    const root = fresh(), counter = join(root, "count");
    const opt = { lockStaleMs: 150, lockPollMs: 10 };
    const a = new VersionCache(root, { fetch: world({ "1.4.0": P140 }, { counterFile: counter, delayMs: 600 }), ...opt });
    const b = new VersionCache(root, { fetch: world({ "1.4.0": P140 }, { counterFile: counter }), ...opt });
    const pa = a.prepare(entry("1.4.0", P140), TARGET);
    await new Promise((r) => setTimeout(r, 50));
    const pb = b.prepare(entry("1.4.0", P140), TARGET);
    const rs = await Promise.all([pa, pb]);
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).length, 1);
  });

  test("a symlink (dangling) lock is removed and retaken", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    symlinkSync(join(root, "nowhere"), join(root, ".locks", "demo__1.4.0__linux-x64-gnu.lock"));
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }), lockPollMs: 10 });
    assert.equal((await cache.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
  });

  test("lock wait timeout has a lock code", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    writeFileSync(join(root, ".locks", "demo__1.4.0__linux-x64-gnu.lock"), `${process.pid}:${Date.now()}:x`);
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": P140 }), lockPollMs: 10, lockWaitMs: 100 });
    const r = await cache.prepare(entry("1.4.0", P140), TARGET);
    assert.equal(r.status, "failed");
    if (r.status === "failed") assert.equal(r.code, "lock-timeout");
  });

  test("startup sweeps orphaned .tmp but never final dirs", async () => {
    const root = fresh();
    const ok = new VersionCache(root, { fetch: world({ "1.4.0": P140 }) });
    assert.equal((await ok.prepare(entry("1.4.0", P140), TARGET)).status, "ready");
    mkdirSync(join(root, ".tmp", "p2147483646.aa-demo-1.5.0-x"), { recursive: true });
    mkdirSync(join(root, ".tmp", `p${process.pid}.bb-live`), { recursive: true });
    mkdirSync(join(root, ".tmp", "legacy-old"), { recursive: true });
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(root, ".tmp", "legacy-old"), old, old);
    new VersionCache(root, { fetch: world({}) });
    assert.deepEqual(readdirSync(join(root, ".tmp")), [`p${process.pid}.bb-live`]);
    assert.ok(existsSync(join(root, "demo", "1.4.0", TARGET, "dist", "index.js")));
  });
});
