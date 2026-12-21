import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, utimesSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { READY_MARKER_FILE, VersionCache } from "../../src/distribution/index.ts";
import { TARGET, dist, entry, sha, world } from "./v2-fixture.ts";

const ROOT = join(import.meta.dirname, ".tmp-cache-test");
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const d = join(ROOT, `c${++n}`); mkdirSync(d, { recursive: true }); return d; };
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
const P140 = dist("1.4.0");
const P150 = dist("1.5.0");
const D140 = sha(P140);

function child(root: string, counter: string, id: string): Promise<{ status: string; fetched: boolean }> {
  const isBun = "Bun" in globalThis;
  const args = [...(isBun ? [] : ["--import", "tsx"]), join(import.meta.dirname, "cache-child.ts"), root, counter, id];
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => (code === 0 ? res(JSON.parse(out.trim().split("\n").pop()!)) : rej(new Error(`child exit ${code}: ${err}`))));
  });
}

describe("digest cache (#82)", () => {
  test("1. two pluginIds in one archive share one digest dir and one fetch (concurrent)", async () => {
    const root = fresh(), counter = join(root, "count");
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }], { counterFile: counter, delayMs: 100 }) });
    const rs = await Promise.all([cache.prepare(entry("alpha", "1.4.0", P140), TARGET), cache.prepare(entry("beta", "1.4.0", P140), TARGET), cache.prepare(entry("alpha", "1.4.0", P140), TARGET)]);
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).length, 1);
    const [a, b] = [cache.resolve("alpha", "1.4.0", TARGET, D140)!, cache.resolve("beta", "1.4.0", TARGET, D140)!];
    assert.equal(a.dir, join(root, D140));
    assert.equal(b.dir, a.dir);
    // 要求した ID の manifest だけ
    assert.equal(a.manifest.pluginId, "alpha");
    assert.equal(b.manifest.pluginId, "beta");
    // 別 ID・別版・別ダイジェスト・別対象は解決しない
    assert.equal(cache.resolve("gamma", "1.4.0", TARGET, D140), undefined);
    assert.equal(cache.resolve("alpha", "1.5.0", TARGET, D140), undefined);
    assert.equal(cache.resolve("alpha", "1.4.0", TARGET, sha(P150)), undefined);
    assert.equal(cache.resolve("alpha", "1.4.0", "darwin-arm64", D140), undefined);
  });

  test("2. concurrent prepare across processes fetches once (file lock)", async () => {
    const root = fresh(), counter = join(root, "count");
    const rs = await Promise.all([child(root, counter, "alpha"), child(root, counter, "beta"), child(root, counter, "alpha")]);
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).length, 1);
    assert.equal(rs.filter((r) => r.fetched).length, 1);
  });

  test("3. a dead or stale lock owner is recovered", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    writeFileSync(join(root, ".locks", `${D140}.lock`), `2147483646:${Date.now()}:x`);
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]), lockPollMs: 10 });
    assert.equal((await cache.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
    const root2 = fresh();
    mkdirSync(join(root2, ".locks"), { recursive: true });
    writeFileSync(join(root2, ".locks", `${D140}.lock`), `${process.pid}:0:x`);
    const c2 = new VersionCache(root2, { fetch: world([{ version: "1.4.0", bytes: P140 }]), lockPollMs: 10, lockStaleMs: 0 });
    assert.equal((await c2.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
  });

  test("4. failure removes only the temp dir and keeps the old digest", async () => {
    const root = fresh();
    const ok = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    assert.equal((await ok.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
    const bad = new VersionCache(root, { fetch: world([{ version: "1.5.0", bytes: P150 }], { failArchives: true }) });
    const r = await bad.prepare(entry("alpha", "1.5.0", P150), TARGET);
    assert.equal(r.status, "failed");
    if (r.status === "failed") assert.match(r.reason, /http-error|500/);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
    assert.equal(bad.resolve("alpha", "1.5.0", TARGET, sha(P150)), undefined);
    assert.ok(bad.resolve("alpha", "1.4.0", TARGET, D140));
    assert.ok(existsSync(join(root, D140, "alpha", "index.js")));
    assert.deepEqual(readdirSync(join(root, ".locks")), []);
  });

  test("5. an old digest is unaffected while a new one is prepared; both are kept", async () => {
    const root = fresh();
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }, { version: "1.5.0", bytes: P150 }], { delayMs: 300 }) });
    assert.equal((await cache.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
    const pending = cache.prepare(entry("alpha", "1.5.0", P150), TARGET);
    assert.equal(cache.resolve("alpha", "1.5.0", TARGET, sha(P150)), undefined);
    assert.match(readFileSync(join(cache.resolve("alpha", "1.4.0", TARGET, D140)!.dir, "alpha", "index.js"), "utf8"), /1\.4\.0/);
    assert.equal((await pending).status, "ready");
    assert.ok(cache.resolve("alpha", "1.4.0", TARGET, D140));
    assert.ok(cache.resolve("alpha", "1.5.0", TARGET, sha(P150)));
  });

  test("6. a dir without a marker, or a damaged one, is not used and not overwritten", async () => {
    const root = fresh();
    const dir = join(root, D140);
    mkdirSync(join(dir, "alpha"), { recursive: true });
    writeFileSync(join(dir, "alpha", "index.js"), "evil");
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    assert.equal(cache.resolve("alpha", "1.4.0", TARGET, D140), undefined);
    assert.equal((await cache.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "failed");
    assert.equal(readFileSync(join(dir, "alpha", "index.js"), "utf8"), "evil");
    assert.ok(!existsSync(join(dir, READY_MARKER_FILE)));
    const root2 = fresh();
    const c2 = new VersionCache(root2, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    await c2.prepare(entry("alpha", "1.4.0", P140), TARGET);
    rmSync(join(root2, D140, "alpha", "index.js"));
    assert.equal(c2.resolve("alpha", "1.4.0", TARGET, D140), undefined);
    const root3 = fresh();
    const c3 = new VersionCache(root3, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    await c3.prepare(entry("alpha", "1.4.0", P140), TARGET);
    writeFileSync(join(root3, D140, READY_MARKER_FILE), "{broken");
    assert.equal(c3.resolve("alpha", "1.4.0", TARGET, D140), undefined);
  });

  test("7. a ready dir is reused (no fetch); a pluginId / version the archive lacks fails", async () => {
    const root = fresh(), counter = join(root, "count");
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }], { counterFile: counter }) });
    await cache.prepare(entry("alpha", "1.4.0", P140), TARGET);
    const again = await cache.prepare(entry("beta", "1.4.0", P140), TARGET);
    assert.ok(again.status === "ready" && !again.fetched);
    assert.equal(lines(counter).length, 1);
    const g = await cache.prepare(entry("gamma", "1.4.0", P140), TARGET);
    assert.ok(g.status === "failed" && g.code === "manifest-invalid");
    const v = await cache.prepare(entry("alpha", "9.9.9", P140), TARGET);
    assert.ok(v.status === "failed" && v.code === "manifest-invalid");
    const t = await cache.prepare(entry("alpha", "1.4.0", P140), "darwin-arm64");
    assert.ok(t.status === "failed" && t.code === "no-artifact");
  });

  test("8. unsafe digests and disabled entries are refused", async () => {
    const root = fresh();
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    const e = entry("alpha", "1.4.0", P140);
    e.artifacts[0]!.sha256 = "../x";
    assert.equal((await cache.prepare(e, TARGET)).status, "failed");
    assert.equal(cache.resolve("alpha", "1.4.0", TARGET, "../x"), undefined);
    assert.equal((await cache.prepare({ ...entry("alpha", "1.4.0", P140), enabled: false }, TARGET)).status, "failed");
  });

  test("9. a SHA-256 mismatch fails and leaves nothing", async () => {
    const root = fresh();
    const e = entry("alpha", "1.4.0", P140);
    e.artifacts[0]!.sha256 = "0".repeat(64);
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    const r = await cache.prepare(e, TARGET);
    assert.ok(r.status === "failed" && r.code === "sha256-mismatch");
    assert.deepEqual(readdirSync(root).filter((x) => !x.startsWith(".")), []);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
  });

  test("heartbeat keeps a live owner's lock from being taken", async () => {
    const root = fresh(), counter = join(root, "count");
    const opt = { lockStaleMs: 150, lockPollMs: 10 };
    const a = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }], { counterFile: counter, delayMs: 600 }), ...opt });
    const b = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }], { counterFile: counter }), ...opt });
    const pa = a.prepare(entry("alpha", "1.4.0", P140), TARGET);
    await new Promise((r) => setTimeout(r, 50));
    const pb = b.prepare(entry("beta", "1.4.0", P140), TARGET);
    const rs = await Promise.all([pa, pb]);
    assert.ok(rs.every((r) => r.status === "ready"));
    assert.equal(lines(counter).length, 1);
  });

  test("a symlink (dangling) lock is removed and retaken", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    symlinkSync(join(root, "nowhere"), join(root, ".locks", `${D140}.lock`));
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]), lockPollMs: 10 });
    assert.equal((await cache.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
  });

  test("lock wait timeout has a lock code", async () => {
    const root = fresh();
    mkdirSync(join(root, ".locks"), { recursive: true });
    writeFileSync(join(root, ".locks", `${D140}.lock`), `${process.pid}:${Date.now()}:x`);
    const cache = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]), lockPollMs: 10, lockWaitMs: 100 });
    const r = await cache.prepare(entry("alpha", "1.4.0", P140), TARGET);
    assert.ok(r.status === "failed" && r.code === "lock-timeout");
  });

  test("startup sweeps orphaned .tmp but never final dirs", async () => {
    const root = fresh();
    const ok = new VersionCache(root, { fetch: world([{ version: "1.4.0", bytes: P140 }]) });
    assert.equal((await ok.prepare(entry("alpha", "1.4.0", P140), TARGET)).status, "ready");
    mkdirSync(join(root, ".tmp", "p2147483646.aa-x"), { recursive: true });
    mkdirSync(join(root, ".tmp", `p${process.pid}.bb-live`), { recursive: true });
    mkdirSync(join(root, ".tmp", "legacy-old"), { recursive: true });
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(root, ".tmp", "legacy-old"), old, old);
    new VersionCache(root, { fetch: world([]) });
    assert.deepEqual(readdirSync(join(root, ".tmp")), [`p${process.pid}.bb-live`]);
    assert.ok(existsSync(join(root, D140, "alpha", "index.js")));
  });
});
