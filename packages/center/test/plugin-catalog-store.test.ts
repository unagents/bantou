import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openPluginCatalogStore, PluginCatalogError, type CatalogChangedEvent } from "../src/plugin-catalog-store.ts";

const plugin = (id: string, over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({
  pluginId: id, enabled: true, source: { type: "https", url: "https://example.test/zeta/versions.json" }, pluginVersion: "1.0.0",
  artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc" }, artifactId: "plugin-1.2.3-linux-x64.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0",
  execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings }, ...over,
});
const tmp = (): string => mkdtempSync(join(tmpdir(), "pcs-"));

describe("plugin catalog store", () => {
  it("初回は乱数の catalogId で revision 0 の空を作る", () => {
    const d = tmp();
    try {
      const s = openPluginCatalogStore({ file: join(d, "c.json") });
      assert.equal(s.snapshot().revision, 0);
      assert.deepEqual(s.snapshot().plugins, []);
      assert.match(s.snapshot().catalogId, /^c-[0-9a-f]{24}$/);
      assert.equal(openPluginCatalogStore({ file: join(d, "c.json") }).snapshot().catalogId, s.snapshot().catalogId);
    } finally { rmSync(d, { recursive: true }); }
  });

  it("同じ内容は据え置き、実行設定だけの変更で +1、再起動で戻さない、event が出る", async () => {
    const d = tmp(); const file = join(d, "c.json");
    try {
      const s = openPluginCatalogStore({ file });
      const ev: CatalogChangedEvent[] = [];
      s.onChange((e) => ev.push(e));
      assert.deepEqual(await s.mutate([{ op: "upsert", plugin: plugin("zeta") }]), { changed: true, revision: 1 });
      assert.deepEqual(await s.mutate([{ op: "upsert", plugin: plugin("zeta") }]), { changed: false, revision: 1 });
      assert.equal(ev.length, 1);
      assert.deepEqual(await s.mutate([{ op: "upsert", plugin: plugin("zeta", {}, { effort: "high" }) }]), { changed: true, revision: 2 });
      assert.equal(ev.length, 2);
      assert.equal(ev[1]!.previousRevision, 1);
      const s2 = openPluginCatalogStore({ file });
      assert.equal(s2.snapshot().revision, 2);
      assert.deepEqual(await s2.mutate([{ op: "upsert", plugin: plugin("zeta", {}, { effort: "high" }) }]), { changed: false, revision: 2 });
    } finally { rmSync(d, { recursive: true }); }
  });

  it("無効化・削除は差分に載り、差分は連続した分だけ、足りなければ完全版", async () => {
    const d = tmp();
    try {
      const s = openPluginCatalogStore({ file: join(d, "c.json"), historyLimit: 3 });
      const id = s.snapshot().catalogId;
      await s.mutate([{ op: "upsert", plugin: plugin("a-one") }]); // 1
      await s.mutate([{ op: "upsert", plugin: plugin("b-two") }]); // 2
      await s.mutate([{ op: "disable", pluginId: "a-one" }]); // 3
      await s.mutate([{ op: "remove", pluginId: "b-two" }]); // 4
      assert.deepEqual(s.read({ catalogId: id, revision: 4 }), { kind: "unchanged", catalogId: id, revision: 4 });
      const dl = s.read({ catalogId: id, revision: 2 });
      assert.equal(dl.kind, "delta");
      if (dl.kind === "delta") {
        assert.equal(dl.fromRevision, 2); assert.equal(dl.revision, 4);
        assert.deepEqual(dl.changes, [{ op: "disable", pluginId: "a-one" }, { op: "remove", pluginId: "b-two" }]);
      }
      assert.equal(s.read({ catalogId: id, revision: 0 }).kind, "snapshot"); // 履歴が足りない（1 は残っていない）
      assert.equal(s.read({ catalogId: "other", revision: 3 }).kind, "snapshot");
      assert.equal(s.read({ catalogId: id, revision: 9 }).kind, "snapshot");
      assert.equal(s.read().kind, "snapshot");
      const up = s.read({ catalogId: id, revision: 3 });
      assert.deepEqual(up.kind === "delta" && up.changes, [{ op: "remove", pluginId: "b-two" }]);
      assert.equal(s.snapshot().plugins[0]!.enabled, false);
      await assert.rejects(s.mutate([{ op: "remove", pluginId: "nope" }]), PluginCatalogError);
    } finally { rmSync(d, { recursive: true }); }
  });

  it("壊れた file は上書きせず投げる", () => {
    const d = tmp(); const file = join(d, "c.json");
    try {
      writeFileSync(file, "{broken");
      assert.throws(() => openPluginCatalogStore({ file }), PluginCatalogError);
      assert.equal(readFileSync(file, "utf8"), "{broken");
    } finally { rmSync(d, { recursive: true }); }
  });

  it("書けない時はメモリも変えず event も出さない", async () => {
    const d = tmp();
    try {
      let fail = false;
      const s = openPluginCatalogStore({ file: join(d, "c.json"), write: (f, c) => { if (fail) throw new Error("disk full"); writeFileSync(f, c); } });
      await s.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      const ev: unknown[] = []; s.onChange((e) => ev.push(e));
      fail = true;
      await assert.rejects(s.mutate([{ op: "upsert", plugin: plugin("zeta", {}, { effort: "high" }) }]), /disk full/);
      assert.equal(s.snapshot().revision, 1);
      assert.deepEqual(s.snapshot().plugins[0]!.execution.settings, {});
      assert.equal(ev.length, 0);
    } finally { rmSync(d, { recursive: true }); }
  });

  it("秘密値・契約違反の変更は断る", async () => {
    const d = tmp();
    try {
      const s = openPluginCatalogStore({ file: join(d, "c.json") });
      await assert.rejects(s.mutate([{ op: "upsert", plugin: plugin("zeta", {}, { apiKey: "sk-abcdefghijklmnopqrstuvwxyz" }) }]), PluginCatalogError);
      await assert.rejects(s.mutate([{ op: "upsert", plugin: plugin("zeta", { extra: 1 }) }]), PluginCatalogError);
      assert.equal(s.snapshot().revision, 0);
    } finally { rmSync(d, { recursive: true }); }
  });
});
