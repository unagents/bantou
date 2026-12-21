import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { VersionCache } from "../../src/distribution/index.ts";
import { createManagedInstance, planLaunch, type LaunchPlan } from "../../src/runner/index.ts";
import type { RunRequest } from "../../src/runtime/contract.ts";
import type { RuntimeEvent } from "../../src/runtime/events.ts";
import { type Kind, TARGET, entry, fakeCliDir, manifest, pack, world } from "./fixture.ts";

const RUNTIME = "Bun" in globalThis ? "bun" : "node";
const ROOT = join(import.meta.dirname, `.tmp-runner-${RUNTIME}`);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const fresh = () => { const d = join(ROOT, `c${++n}`); mkdirSync(d, { recursive: true }); return d; };

async function prepared(kind: Kind, version = "1.4.0", over: Record<string, unknown> = {}, entryPath?: string) {
  const root = fresh();
  const bytes = pack(version, kind, over, entryPath);
  const cache = new VersionCache(root, { fetch: world({ [version]: bytes }) });
  const plugin = entry(version, bytes);
  const r = await cache.prepare(plugin, TARGET);
  assert.equal(r.status, "ready", JSON.stringify(r));
  return { root, cache, plugin, dir: cache.resolve("demo", version, TARGET)! };
}
const plan = (p: Awaited<ReturnType<typeof prepared>>): LaunchPlan => {
  const r = planLaunch(p.cache, p.plugin, TARGET, RUNTIME);
  assert.ok(r.ok, JSON.stringify(r));
  return r.plan;
};
const REQ = { mode: "worker", cwd: ROOT, profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "" } } as RunRequest;
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

const iters = new WeakMap<object, AsyncIterator<RuntimeEvent>>();
/** 同じ events から続けて読む（for-await の break は iterator を閉じるので、iterator を使い回す）。 */
async function collect(events: AsyncIterable<RuntimeEvent>, until: (e: RuntimeEvent) => boolean): Promise<RuntimeEvent[]> {
  let it = iters.get(events);
  if (!it) { it = events[Symbol.asyncIterator](); iters.set(events, it); }
  const out: RuntimeEvent[] = [];
  for (;;) {
    const r = await it.next();
    if (r.done) break;
    out.push(r.value);
    if (until(r.value)) break;
  }
  return out;
}
const notice = (evs: RuntimeEvent[], code: string) => (evs.find((e) => e.kind === "notice" && e.code === code) as { text: string } | undefined)?.text;

describe(`managed runner contract (${RUNTIME})`, () => {
  for (const kind of ["node-module", "native-addon", "cli-adapter"] as const) {
    test(`${kind}: loads only in a child, probe + start + send + close`, async () => {
      const p = await prepared(kind);
      const cliDir = fakeCliDir(p.root);
      const spawned: number[] = [];
      const inst = createManagedInstance(plan(p), { parentEnv: { PATH: `${cliDir}:${process.env.PATH}` }, onSpawn: (pid) => spawned.push(pid) });
      const pr = await inst.probe({ platform: process.platform, env: {} });
      assert.equal(pr.available, true, JSON.stringify(pr));
      if (kind === "cli-adapter" && pr.available) assert.equal(pr.version, "fakecli 9.9");
      const h = inst.start(REQ, new AbortController().signal);
      const first = await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
      assert.notEqual(Number(notice(first, "pid")), process.pid);
      assert.equal(notice(first, "version"), "1.4.0");
      assert.deepEqual((await h.send({ text: "hello" })).accepted, true);
      const echo = await collect(h.events, (e) => e.kind === "notice" && e.code === "echo");
      assert.equal(notice(echo, "echo"), "hello");
      await h.close();
      const rest = await collect(h.events, (e) => e.kind === "run_end");
      assert.equal(rest.at(-1)?.kind, "run_end");
      assert.ok(spawned.length >= 2 && spawned.every(gone), "no child remains");
    });
  }

  test("cli-adapter: a missing CLI is reported, not bundled", async () => {
    const p = await prepared("cli-adapter");
    const inst = createManagedInstance(plan(p), { parentEnv: { PATH: "/nonexistent" } });
    const pr = await inst.probe({ platform: process.platform, env: {} });
    assert.equal(pr.available, false);
    if (!pr.available) assert.equal(pr.code, "executable_missing");
  });

  test("child env has no package credentials; HOME and the usual env pass like for the CLIs", async () => {
    const p = await prepared("node-module");
    const parentEnv = { PATH: process.env.PATH, HOME: "/home/x", NPM_TOKEN: "npm_x", NODE_AUTH_TOKEN: "t", BANTOU_PACKAGE_READ: "x", BANTOU_PACKAGE_READ_TOKEN: "y", AWS_SECRET_ACCESS_KEY: "s" };
    const h = createManagedInstance(plan(p), { parentEnv }).start(REQ, new AbortController().signal);
    const evs = await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
    const keys = JSON.parse(notice(evs, "env")!) as string[];
    for (const bad of ["NPM_TOKEN", "NODE_AUTH_TOKEN", "BANTOU_PACKAGE_READ", "BANTOU_PACKAGE_READ_TOKEN"]) assert.ok(!keys.includes(bad), bad);
    assert.ok(keys.includes("HOME") && keys.includes("AWS_SECRET_ACCESS_KEY"));
    assert.ok(keys.includes("BANTOU_PLUGIN_VERSION"));
    await h.close();
  });

  test("child crash does not take down the host and returns a reason", async () => {
    const p = await prepared("node-module");
    const h = createManagedInstance(plan(p)).start(REQ, new AbortController().signal);
    await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
    void h.send({ text: "crash" });
    const evs = await collect(h.events, (e) => e.kind === "run_end");
    const end = evs.at(-1) as Extract<RuntimeEvent, { kind: "run_end" }>;
    assert.equal(end.result.outcome, "error");
    assert.equal(end.result.error?.code, "crashed");
    assert.match(end.result.error!.message, /code 3/);
    const r = await h.send({ text: "again" });
    assert.equal(r.accepted, false);
    await h.close();
  });

  test("an unresponsive child gives timed_out and is killed", async () => {
    const p = await prepared("node-module");
    const spawned: number[] = [];
    const inst = createManagedInstance(plan(p), { requestTimeoutMs: 300, closeGraceMs: 200, onSpawn: (x) => spawned.push(x) });
    const h = inst.start(REQ, new AbortController().signal);
    await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
    const r = await h.send({ text: "hang" });
    assert.equal(r.accepted, false);
    if (!r.accepted) assert.equal(r.code, "timed_out");
    await h.close();
    assert.ok(spawned.every(gone));
  });

  test("close stops the child's process group (no grandchild left)", async () => {
    const p = await prepared("node-module");
    const h = createManagedInstance(plan(p), { closeGraceMs: 200 }).start(REQ, new AbortController().signal);
    await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
    await h.send({ text: "grandchild" });
    const evs = await collect(h.events, (e) => e.kind === "notice" && e.code === "gc");
    const gc = Number(notice(evs, "gc"));
    await h.close();
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(gone(gc), "grandchild is gone");
  });

  test("startup failure (load error / protocol mismatch / unsupported runtime) is an error event", async () => {
    const p = await prepared("node-module");
    const bad = { ...plan(p), entry: join(p.dir, "bantou-plugin.json") }; // JSON は module として読めない
    const h = createManagedInstance(bad).start(REQ, new AbortController().signal);
    const evs = await collect(h.events, (e) => e.kind === "run_end");
    const end = evs.at(-1) as Extract<RuntimeEvent, { kind: "run_end" }>;
    assert.equal(end.result.outcome, "error");
    const other = RUNTIME === "node" ? "bun" : "node";
    const q = await prepared("node-module", "1.4.0", { runtimes: [{ name: other, range: ">=1.0" }] });
    const r = planLaunch(q.cache, q.plugin, TARGET, RUNTIME);
    assert.ok(!r.ok && r.code === "runtime-unsupported");
  });
});

describe(`loader refusals (${RUNTIME})`, () => {
  test("only the allowed entrypoint of a prepared pack starts; unprepared is refused", async () => {
    const p = await prepared("node-module");
    assert.ok(planLaunch(p.cache, p.plugin, TARGET, RUNTIME).ok);
    const other = { ...p.plugin, pluginVersion: "9.9.9" };
    const r = planLaunch(p.cache, other, TARGET, RUNTIME);
    assert.ok(!r.ok && r.code === "not-prepared");
  });

  test("path escape in the manifest is refused", async () => {
    const p = await prepared("node-module");
    const m = manifest("1.4.0", "node-module", "../outside.js");
    writeFileSync(join(p.dir, "bantou-plugin.json"), JSON.stringify(m));
    const r = planLaunch(p.cache, p.plugin, TARGET, RUNTIME);
    assert.ok(!r.ok && (r.code === "manifest-invalid" || r.code === "entrypoint-invalid"), JSON.stringify(r));
  });

  test("a symlinked directory escaping the pack is refused just before launch", async () => {
    const p = await prepared("node-module");
    assert.ok(planLaunch(p.cache, p.plugin, TARGET, RUNTIME).ok);
    const outside = join(p.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "index.mjs"), "export const create = () => ({});\n");
    renameSync(join(p.dir, "dist"), join(p.root, "dist-moved"));
    symlinkSync(outside, join(p.dir, "dist"));
    const r = planLaunch(p.cache, p.plugin, TARGET, RUNTIME);
    assert.ok(!r.ok && r.code === "entrypoint-invalid", JSON.stringify(r));
  });

  test("manifest that disagrees with the catalog entry is refused", async () => {
    const p = await prepared("node-module");
    writeFileSync(join(p.dir, "bantou-plugin.json"), JSON.stringify(manifest("9.9.9", "node-module", "dist/index.mjs")));
    const r = planLaunch(p.cache, p.plugin, TARGET, RUNTIME);
    assert.ok(!r.ok && r.code === "manifest-mismatch", JSON.stringify(r));
    const p2 = await prepared("node-module");
    const sha = { ...p2.plugin, artifacts: [{ ...p2.plugin.artifacts[0]!, sha256: "0".repeat(64) }] };
    const r2 = planLaunch(p2.cache, sha, TARGET, RUNTIME);
    assert.ok(!r2.ok && r2.code === "manifest-mismatch");
  });

  test("unknown entrypoint kind is refused", async () => {
    const p = await prepared("node-module");
    const m = manifest("1.4.0", "node-module", "dist/index.mjs");
    (m.entrypoint as { kind: string }).kind = "shell";
    writeFileSync(join(p.dir, "bantou-plugin.json"), JSON.stringify(m));
    assert.ok(!planLaunch(p.cache, p.plugin, TARGET, RUNTIME).ok);
  });

  test("1.4.0 and 1.5.0 coexist; each starts from the requested version's dir", async () => {
    const root = fresh();
    const b4 = pack("1.4.0", "node-module"), b5 = pack("1.5.0", "node-module");
    const cache = new VersionCache(root, { fetch: world({ "1.4.0": b4, "1.5.0": b5 }) });
    const pl4 = entry("1.4.0", b4), pl5 = entry("1.5.0", b5);
    assert.equal((await cache.prepare(pl4, TARGET)).status, "ready");
    assert.equal((await cache.prepare(pl5, TARGET)).status, "ready");
    for (const [pl, v] of [[pl5, "1.5.0"], [pl4, "1.4.0"]] as const) {
      const r = planLaunch(cache, pl, TARGET, RUNTIME);
      assert.ok(r.ok);
      if (!r.ok) return;
      assert.ok(r.plan.dir.includes(`/${v}/`));
      const h = createManagedInstance(r.plan).start(REQ, new AbortController().signal);
      const evs = await collect(h.events, (e) => e.kind === "notice" && e.code === "env");
      assert.equal(notice(evs, "version"), v);
      await h.close();
    }
    assert.equal(readFileSync(join(cache.resolve("demo", "1.4.0", TARGET)!, "dist/index.mjs"), "utf8").includes("create"), true);
  });
});
