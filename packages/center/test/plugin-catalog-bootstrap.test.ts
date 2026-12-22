import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { OFFICIAL_PLUGIN_DECLARATIONS } from "../src/official-plugin-declarations.ts";

const decl = (id: string, version = "1.0.0") => ({
  pluginId: id, enabled: true, source: { type: "https", url: "https://example.test/zeta/versions.json" }, pluginVersion: version,
  artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc" }, artifactId: "plugin-1.2.3-linux-x64.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0",
  execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} },
}) as any;
const D = [decl("claude"), decl("codex")];
const withDir = async (fn: (file: string) => Promise<void> | void) => {
  const d = mkdtempSync(join(tmpdir(), "pcb-"));
  try { await fn(join(d, "agent-plugin-catalog.json")); } finally { rmSync(d, { recursive: true }); }
};
const noTimers = { setTimer: () => ({}), clearTimer: () => {} };
const ids = (file: string) => openPluginCatalogStore({ file }).snapshot().plugins.map((p) => p.pluginId).sort();

describe("plugin catalog bootstrap", () => {
  it("同梱の宣言は今は空", () => { assert.equal(OFFICIAL_PLUGIN_DECLARATIONS.length, 0); });

  it("新規で公式 2 つを 1 回だけ登録（revision 1）。再起動・版が上がった再起動で上書きしない", () => withDir((file) => {
    const writes: string[] = [];
    const h = bootstrapPluginCatalog({ file, declarations: D, ...noTimers });
    assert.equal(h.store!.snapshot().revision, 1);
    assert.deepEqual(ids(file), ["claude", "codex"]);
    const before = readFileSync(file, "utf8"); writes.push(before);
    bootstrapPluginCatalog({ file, declarations: D, ...noTimers }).close();
    bootstrapPluginCatalog({ file, declarations: [decl("claude", "2.0.0"), decl("codex", "2.0.0")], ...noTimers }).close();
    assert.equal(readFileSync(file, "utf8"), before);
    assert.equal(h.store!.snapshot().plugins[0]!.pluginVersion, "1.0.0");
  }));

  it("消した公式を足し直さない", async () => withDir(async (file) => {
    bootstrapPluginCatalog({ file, declarations: D, ...noTimers });
    await openPluginCatalogStore({ file }).mutate([{ op: "remove", pluginId: "codex" }]);
    bootstrapPluginCatalog({ file, declarations: D, ...noTimers });
    assert.deepEqual(ids(file), ["claude"]);
  }));

  it("宣言が空なら file を作らない", () => withDir((file) => {
    const h = bootstrapPluginCatalog({ file, declarations: [] });
    assert.equal(existsSync(file), false);
    assert.equal(h.store, null);
    assert.deepEqual(h.statuses(), []);
  }));

  it("起動は取得を待たない（prepare は同期の間は呼ばれない）", () => withDir(async (file) => {
    let called = 0;
    const h = bootstrapPluginCatalog({ file, declarations: D, prepare: async () => { called++; } });
    assert.equal(called, 0);
    assert.ok(h.statuses().every((s) => s.state === "not-installed"));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(called, 2);
    assert.ok(h.statuses().every((s) => s.state === "ready"));
    h.close();
  }));

  it("取得の失敗は未導入と再試行（バックオフ）。成功したら ready", () => withDir(async (file) => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    let fail = true; const delays: number[] = [];
    const h = bootstrapPluginCatalog({
      file, declarations: [decl("claude")], backoffBaseMs: 100, backoffMaxMs: 250, now: () => 0,
      prepare: async () => { if (fail) throw new Error("offline"); },
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {},
    });
    const run = async () => { const t = timers.shift()!; delays.push(t.ms); t.fn(); await new Promise((r) => setImmediate(r)); };
    await run(); // 初回（0ms）
    let s = h.statuses()[0]!;
    assert.deepEqual([s.state, s.attempts, s.lastError, s.nextRetryAt], ["not-installed", 1, "offline", 100]);
    await run(); await run();
    assert.deepEqual(delays, [0, 100, 200]);
    assert.equal(timers[0]!.ms, 250); // 上限
    fail = false; await run();
    s = h.statuses()[0]!;
    assert.deepEqual([s.state, s.lastError, s.nextRetryAt], ["ready", null, null]);
    assert.equal(timers.length, 0);
  }));

  it("既定の準備は「準備の仕組みが無い」で未導入", () => withDir(async (file) => {
    const logs: string[] = []; const timers: Array<() => void> = [];
    const h = bootstrapPluginCatalog({ file, declarations: [decl("claude")], log: (m) => logs.push(m), setTimer: (fn) => { timers.push(fn); return 1; }, clearTimer: () => {} });
    timers.shift()!(); await new Promise((r) => setImmediate(r));
    assert.equal(h.statuses()[0]!.state, "not-installed");
    assert.equal(h.statuses()[0]!.lastError, "準備の仕組みが無い");
    h.close();
  }));

  it("壊れた履歴は捨て、本体は保つ（read は snapshot）", () => withDir((file) => {
    bootstrapPluginCatalog({ file, declarations: D, ...noTimers });
    const o = JSON.parse(readFileSync(file, "utf8"));
    o.history = [{ revision: "x", changes: 1 }];
    writeFileSync(file, JSON.stringify(o));
    const s = openPluginCatalogStore({ file });
    assert.equal(s.snapshot().revision, 1);
    assert.equal(s.read({ catalogId: s.snapshot().catalogId, revision: 0 }).kind, "snapshot");
  }));
});
