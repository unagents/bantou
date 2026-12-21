import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { createPluginLoader, LoaderError, resolveEntry, type VerifiedPack } from "../../src/loader/index.ts";
import type { AgentDeps, AgentHandle, RuntimeEvent } from "../../src/runtime/index.ts";
import { testDeps } from "../../src/runtime/testing/index.ts";

const testingUrl = new URL("../../src/runtime/testing/index.ts", import.meta.url).href;
const base = mkdtempSync(join(resolve(process.env.TMPDIR ?? "."), "loader-"));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

/** pack を作る。入口は dummyCli を id・版だけ変えて export する（読み込まれた回数は globalThis に数える）。 */
function makePack(pluginId: string, version: string, digest: string, src?: string, entry = "index.mjs"): VerifiedPack {
  const dir = join(base, `p${n++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, entry), src ?? `
import { dummyCli } from ${JSON.stringify(testingUrl)};
globalThis.__loads = (globalThis.__loads ?? 0) + 1;
const p = dummyCli();
export const plugin = { manifest: { ...p.manifest, id: ${JSON.stringify(pluginId)}, label: ${JSON.stringify(version + digest)} }, create: p.create };
`);
  return { dir, pluginId, version, digest, entry };
}
const counting = () => { const urls: string[] = []; return { urls, importModule: (u: string) => { urls.push(u); return import(u); } }; };
const startReq = () => ({ mode: "interactive" as const, cwd: ".", profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "" } });
const rejects = (p: Promise<unknown>, code: string) => assert.rejects(p, (e) => e instanceof LoaderError && e.code === code);

describe("loader: import timing", () => {
  it("does not import until load is requested; concurrent loads import once; cached afterwards", async () => {
    const c = counting();
    const loader = createPluginLoader(c);
    const pack = makePack("lz-a", "1.0.0", "d1");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(c.urls.length, 0);
    const [a, b, d] = await Promise.all([loader.load(pack), loader.load(pack), loader.load({ ...pack })]);
    assert.equal(c.urls.length, 1);
    assert.equal(a, b); assert.equal(a, d);
    await loader.load(pack);
    assert.equal(c.urls.length, 1);
    assert.ok(c.urls[0]!.startsWith("file:///"));
    assert.equal(loader.size(), 1);
  });
  it("a failed load is reported and can be retried (no cache of failure)", async () => {
    let calls = 0;
    const loader = createPluginLoader({ importModule: async () => { calls++; throw new Error("boom"); } });
    const pack = makePack("lz-f", "1", "d");
    await rejects(loader.load(pack), "load-failed");
    await rejects(loader.load(pack), "load-failed");
    assert.equal(calls, 2);
  });
  it("two versions coexist; a different digest is a separate entry", async () => {
    const c = counting();
    const loader = createPluginLoader(c);
    const v1 = makePack("co-a", "1.0.0", "dg1"), v2 = makePack("co-a", "2.0.0", "dg2"), v1x = makePack("co-a", "1.0.0", "dg-other");
    const [p1, p2, p3] = await Promise.all([loader.load(v1), loader.load(v2), loader.load(v1x)]);
    assert.equal(c.urls.length, 3);
    assert.equal(loader.size(), 3);
    assert.notEqual(p1, p2); assert.notEqual(p1, p3);
    assert.equal(await loader.load(v1), p1);
    assert.equal(c.urls.length, 3);
  });
});

describe("loader: entry resolution", () => {
  it("rejects escape, absolute, symlink out, directory and missing entries", async () => {
    const pack = makePack("en-a", "1", "d");
    const outside = join(base, "outside.mjs");
    writeFileSync(outside, "export const plugin = {}");
    symlinkSync(outside, join(pack.dir, "link.mjs"));
    symlinkSync(base, join(pack.dir, "dirlink"));
    mkdirSync(join(pack.dir, "sub"));
    const c = counting();
    const loader = createPluginLoader(c);
    await rejects(loader.load({ ...pack, entry: "../outside.mjs" }), "entry-escape");
    await rejects(loader.load({ ...pack, entry: outside }), "entry-escape");
    await rejects(loader.load({ ...pack, entry: "link.mjs" }), "entry-escape");
    await rejects(loader.load({ ...pack, entry: "dirlink/outside.mjs" }), "entry-escape");
    await rejects(loader.load({ ...pack, entry: "sub" }), "entry-missing");
    await rejects(loader.load({ ...pack, entry: "nope.mjs" }), "entry-missing");
    await rejects(loader.load({ ...pack, dir: join(base, "no-such") }), "entry-missing");
    assert.equal(c.urls.length, 0);
  });
  it("a symlink that stays inside the pack resolves to the real file URL", async () => {
    const pack = makePack("en-b", "1", "d");
    symlinkSync(join(pack.dir, "index.mjs"), join(pack.dir, "alias.mjs"));
    const r = await resolveEntry({ ...pack, entry: "alias.mjs" });
    assert.ok(r.url.endsWith("/index.mjs"));
  });
});

describe("loader: contract exports", () => {
  it("rejects modules that do not match the contract with typed errors", async () => {
    const loader = createPluginLoader();
    await rejects(loader.load(makePack("ct-a", "1", "d", "export const x = 1;")), "contract-mismatch");
    await rejects(loader.load(makePack("ct-b", "1", "d", "export const plugin = { manifest: {}, create() {} };")), "contract-mismatch");
    await rejects(loader.load(makePack("ct-c", "1", "d", "export const plugin = { manifest: { schemaVersion: 1, id: 'ct-c' } };")), "contract-mismatch");
    await rejects(loader.load(makePack("ct-d", "1", "d", "throw new Error('syntax-ish');")), "load-failed");
    // id が pack の pluginId と違う
    const other = makePack("ct-e", "1", "d");
    await rejects(loader.load({ ...other, pluginId: "ct-zzz" }), "contract-mismatch");
  });
  it("accepts a default export as well", async () => {
    const pack = makePack("ct-f", "1", "d", `import { dummyCli } from ${JSON.stringify(testingUrl)}; const p = dummyCli(); export default { manifest: { ...p.manifest, id: "ct-f" }, create: p.create };`);
    assert.equal((await createPluginLoader().load(pack)).manifest.id, "ct-f");
  });
  it("create failure is typed", async () => {
    const pack = makePack("ct-g", "1", "d", `import { dummyCli } from ${JSON.stringify(testingUrl)}; const p = dummyCli(); export const plugin = { manifest: { ...p.manifest, id: "ct-g" }, create() { return {}; } };`);
    await rejects(createPluginLoader().createAgent(pack, testDeps()), "contract-mismatch");
  });
});

describe("loader: runs share a module but not state", () => {
  it("two runs of the same module keep events, interrupt and approvals apart", async () => {
    const loader = createPluginLoader();
    const pack = makePack("rs-a", "1", "d");
    const asked: string[] = [];
    const depsFor = (tag: string): AgentDeps => ({ ...testDeps(), approval: async (r) => { asked.push(`${tag}:${(r.input as { text: string }).text}`); return { decision: "allow" }; } });
    const [i1, i2] = await Promise.all([loader.createAgent(pack, depsFor("A")), loader.createAgent(pack, depsFor("B"))]);
    assert.equal((globalThis as { __loads?: number }).__loads !== undefined, true);
    const ac1 = new AbortController(), ac2 = new AbortController();
    const h1 = i1.start(startReq(), ac1.signal), h2 = i2.start(startReq(), ac2.signal);
    const it1 = h1.events[Symbol.asyncIterator](), it2 = h2.events[Symbol.asyncIterator]();
    const next = async (it: AsyncIterator<RuntimeEvent>, pred: (e: RuntimeEvent) => boolean) => { for (;;) { const r = await it.next(); if (r.done) throw new Error("ended"); if (pred(r.value)) return r.value; } };
    await Promise.all([next(it1, (e) => e.kind === "status"), next(it2, (e) => e.kind === "status")]);
    await h1.send({ text: "hold-1" });
    await h2.send({ text: "plain-2" });
    const t2 = await next(it2, (e) => e.kind === "assistant_block");
    assert.equal((t2 as { text: string }).text, "echo:plain-2");
    await h1.interrupt(); // run1 だけ止まる
    const ev1 = await next(it1, (e) => e.kind === "turn_end");
    assert.deepEqual({ k: ev1.kind, r: (ev1 as { result: string }).result }, { k: "turn_end", r: "interrupted" });
    await assert.rejects(h2.interrupt(), { code: "not_running" }); // run2 は待機中
    await h1.send({ text: "ask:x1" });
    await h2.send({ text: "ask:x2" });
    const n1 = await next(it1, (e) => e.kind === "notice" && e.code === "approval");
    const n2 = await next(it2, (e) => e.kind === "notice" && e.code === "approval");
    assert.ok(n1 && n2);
    assert.deepEqual(asked.sort(), ["A:ask:x1", "B:ask:x2"]);
    await Promise.all([h1.close(), h2.close()]);
  });
});

describe("loader: no pre-fetch path, no credentials", () => {
  it("loader sources do not import distribution (prepare/add/place never run code)", () => {
    const src = readFileSync(new URL("../../src/loader/index.ts", import.meta.url), "utf8");
    const specs = [...src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(specs.length > 0);
    for (const s of specs) assert.ok(!/distribution|cache|acquire|install/.test(s!), s);
    assert.ok(!/VersionCache|\.prepare\(/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
  });
  it("credential-looking input is refused, and plugin deps carry none", async () => {
    const loader = createPluginLoader();
    const pack = makePack("cr-a", "1", "d");
    await rejects(loader.load({ ...pack, fetchToken: "s3cret" } as VerifiedPack), "invalid-input");
    await rejects(loader.load({ ...pack, dir: "" }), "invalid-input");
    let seen: AgentDeps | undefined;
    const p2 = makePack("cr-b", "1", "d");
    const l2 = createPluginLoader({ importModule: async (u) => { const m = await import(u) as { plugin: { create: (d: AgentDeps) => unknown } }; const orig = m.plugin.create; return { plugin: { ...m.plugin, create: (d: AgentDeps) => { seen = d; return orig.call(m.plugin, d); } } }; } });
    const deps = testDeps();
    await l2.createAgent(p2, deps);
    assert.ok(seen);
    assert.ok(!JSON.stringify(Object.keys(seen!)).match(/token|secret|auth(?!orization)/i));
    assert.ok(!JSON.stringify(seen).includes("s3cret"));
  });
});
